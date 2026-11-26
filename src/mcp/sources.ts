/**
 * 多数据源：一个 MCP 服务同时挂 Chrome 扩展与 Zotero 插件两个本地桥。
 *
 * 两端跑的是同一套线协议（各自主动长轮询自己的桥），差别只是监听端口和
 * 配对 token。对 agent 来说只有一套工具：检索/列表/概览把两边的结果合并，
 * get 按 id 在哪一边就取哪一边。
 *
 * 合并规则刻意保持"朴素"：
 * - search / list 去重后按时间倒序截断，不跨源比分数（两端 BM25 语料不同，
 *   分数不可比）；
 * - overview 把计数相加、域名 Top 重排、时间范围取并集。
 */

import type { BridgeOp } from "../bridge/protocol.js";
import { BridgeServer, BridgeError } from "../bridge/server.js";
import type { ClipSummary, OverviewResult, SearchResult } from "../bridge/protocol.js";

export type SourceName = "chrome" | "zotero";

export interface SourceDescriptor {
  name: SourceName;
  bridge: BridgeServer;
}

export interface SourceHealth {
  name: SourceName;
  connected: boolean;
  lastSeenAt: number | null;
  port: number;
}

const SOURCE_LABEL: Record<SourceName, string> = {
  chrome: "Chrome 扩展",
  zotero: "Zotero 插件",
};

function offlineMessage(): string {
  return (
    "两个本地知识库都没有连上。排错：1) Chrome 是否在运行、Renota 扩展设置里「本地 Agent 访问」是否开启；" +
    "2) Zotero 是否在运行、插件设置里「本地 MCP 桥」是否开启；" +
    "3) 两边的配对 token 是否与 ~/.renota-mcp/config.json 一致。"
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export class SourceSet {
  constructor(private readonly sources: SourceDescriptor[]) {}

  get all(): SourceDescriptor[] {
    return this.sources;
  }

  online(): SourceDescriptor[] {
    return this.sources.filter((source) => source.bridge.connected);
  }

  health(): SourceHealth[] {
    return this.sources.map((source) => ({
      name: source.name,
      connected: source.bridge.connected,
      lastSeenAt: source.bridge.lastSeen || null,
      port: source.bridge.boundPort,
    }));
  }

  async call(op: BridgeOp, args: Record<string, unknown> = {}): Promise<unknown> {
    const online = this.online();
    if (online.length === 0) {
      throw new BridgeError("client_offline", offlineMessage());
    }

    switch (op) {
      case "ping":
        return { protocol: 1, sources: this.health().map((source) => ({ name: source.name, connected: source.connected })) };
      case "search":
        return this.mergeSearch(online, args);
      case "get":
        return this.getFromAny(online, args);
      case "list":
        return this.mergeList(online, args);
      case "overview":
        return this.mergeOverview(online);
      default:
        throw new BridgeError("unknown_op", `不认识的操作：${String(op)}`);
    }
  }

  /** 并发问每个源；单源失败不影响其他源（多源时尽力而为）。 */
  private async ask<T>(source: SourceDescriptor, op: BridgeOp, args: Record<string, unknown>): Promise<T | null> {
    try {
      return (await source.bridge.call(op, args)) as T;
    } catch (error) {
      if (this.sources.length === 1) throw error;
      return null;
    }
  }

  private async mergeSearch(online: SourceDescriptor[], args: Record<string, unknown>): Promise<SearchResult> {
    const limit = clamp(Number(args["limit"] ?? 10) || 10, 1, 50);
    const results = await Promise.all(online.map((source) => this.ask<SearchResult>(source, "search", args)));

    const seen = new Set<string>();
    const items: ClipSummary[] = [];
    let total = 0;
    let relaxed = false;

    for (const result of results) {
      if (!result) continue;
      total += Number(result.total ?? result.items?.length ?? 0);
      if (result.relaxed) relaxed = true;
      for (const item of result.items ?? []) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        items.push(item);
      }
    }

    items.sort((a, b) => b.createdAt - a.createdAt);
    return {
      items: items.slice(0, limit),
      total,
      ...(relaxed ? { relaxed } : {}),
    };
  }

  private async mergeList(
    online: SourceDescriptor[],
    args: Record<string, unknown>,
  ): Promise<{ items: ClipSummary[] }> {
    const limit = clamp(Number(args["limit"] ?? 20) || 20, 1, 50);
    const results = await Promise.all(
      online.map((source) => this.ask<{ items: ClipSummary[] }>(source, "list", args)),
    );

    const seen = new Set<string>();
    const items: ClipSummary[] = [];
    for (const result of results) {
      for (const item of result?.items ?? []) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        items.push(item);
      }
    }
    items.sort((a, b) => b.updatedAt - a.updatedAt);
    return { items: items.slice(0, limit) };
  }

  private async getFromAny(
    online: SourceDescriptor[],
    args: Record<string, unknown>,
  ): Promise<{ clip: unknown }> {
    const wantId = typeof args.id === "string" ? args.id : "";
    const results = await Promise.allSettled(online.map((source) => source.bridge.call("get", args)));
    let lastError: unknown;
    let fallback: { clip: unknown } | undefined;
    for (const result of results) {
      if (result.status === "fulfilled") {
        const value = result.value as { clip?: { id?: string } };
        // 有源没按 id 过滤（或返回了别的条目）时，不能把它当成命中。
        if (!wantId || value.clip?.id === wantId) return value as { clip: unknown };
        fallback ??= value as { clip: unknown };
      } else {
        lastError = result.reason;
      }
    }
    if (fallback) return fallback;
    throw lastError instanceof Error ? lastError : new BridgeError("not_found", "没有找到这条知识条目");
  }

  private async mergeOverview(online: SourceDescriptor[]): Promise<OverviewResult> {
    const results = await Promise.all(online.map((source) => this.ask<OverviewResult>(source, "overview", {})));

    const types: Record<string, number> = {};
    const origins: Record<string, number> = {};
    const domains = new Map<string, number>();
    let total = 0;
    let from: number | null = null;
    let to: number | null = null;

    for (const result of results) {
      if (!result) continue;
      total += Number(result.total ?? 0);
      for (const [key, value] of Object.entries(result.types ?? {})) {
        types[key] = (types[key] ?? 0) + Number(value ?? 0);
      }
      for (const [key, value] of Object.entries(result.origins ?? {})) {
        origins[key] = (origins[key] ?? 0) + Number(value ?? 0);
      }
      for (const entry of result.domains ?? []) {
        domains.set(entry.domain, (domains.get(entry.domain) ?? 0) + entry.count);
      }
      const start = result.timeRange?.from;
      const end = result.timeRange?.to;
      if (typeof start === "number" && start > 0) from = from === null ? start : Math.min(from, start);
      if (typeof end === "number" && end > 0) to = to === null ? end : Math.max(to, end);
    }

    return {
      total,
      types,
      origins,
      domains: [...domains.entries()]
        .map(([domain, count]) => ({ domain, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 20),
      timeRange: { from: from ?? 0, to: to ?? 0 },
    };
  }
}

export { SOURCE_LABEL };
