// 多源合并：两个客户端（Chrome / Zotero）各自一个桥，工具层看到的是合并结果。

import { describe, expect, it } from "vitest";
import type { BridgeServer } from "../src/bridge/server.js";
import { BridgeError } from "../src/bridge/server.js";
import { SourceSet } from "../src/mcp/sources.js";
import type { ClipSummary, OverviewResult } from "../src/bridge/protocol.js";

function summary(id: string, createdAt: number, updatedAt = createdAt): ClipSummary {
  return {
    id,
    title: id,
    type: "web_clip",
    origin: "chrome",
    domain: "",
    url: "",
    createdAt,
    updatedAt,
    snippet: "",
    tags: [],
  };
}

function fakeBridge(
  handler: (op: string, args: Record<string, unknown>) => unknown,
  options: { connected?: boolean } = {},
): BridgeServer {
  return {
    connected: options.connected ?? true,
    lastSeen: Date.now(),
    boundPort: 0,
    call: async (op: string, args: Record<string, unknown> = {}) => handler(op, args),
  } as unknown as BridgeServer;
}

describe("SourceSet", () => {
  it("search 合并两源、按 id 去重、按创建时间倒序截断", async () => {
    const chrome = fakeBridge((op) => {
      if (op !== "search") throw new Error(`unexpected ${op}`);
      return { items: [summary("a", 100), summary("b", 300)], total: 2 };
    });
    const zotero = fakeBridge((op) => {
      if (op !== "search") throw new Error(`unexpected ${op}`);
      // b 与 Chrome 那边重复：只应出现一次
      return { items: [summary("b", 300), summary("c", 200)], total: 2, relaxed: true };
    });

    const sources = new SourceSet([
      { name: "chrome", bridge: chrome },
      { name: "zotero", bridge: zotero },
    ]);
    const result = (await sources.call("search", { query: "x", limit: 2 })) as {
      items: ClipSummary[];
      total: number;
      relaxed?: boolean;
    };

    expect(result.items.map((item) => item.id)).toEqual(["b", "c"]);
    expect(result.total).toBe(4);
    expect(result.relaxed).toBe(true);
  });

  it("get 先问 Chrome，Chrome 没有时从 Zotero 取到", async () => {
    const chrome = fakeBridge(() => {
      throw new BridgeError("unknown_op", "没有");
    });
    const zotero = fakeBridge(() => ({ clip: { id: "z1", content: "来自 Zotero" } }));

    const sources = new SourceSet([
      { name: "chrome", bridge: chrome },
      { name: "zotero", bridge: zotero },
    ]);
    const result = (await sources.call("get", { id: "z1" })) as { clip: { content: string } };
    expect(result.clip.content).toBe("来自 Zotero");
  });

  it("get 忽略了 id 不匹配的返回（源没按 id 过滤时也不能张冠李戴）", async () => {
    const chrome = fakeBridge(() => ({ clip: { id: "other", content: "不是它" } }));
    const zotero = fakeBridge(() => ({ clip: { id: "z1", content: "来自 Zotero" } }));

    const sources = new SourceSet([
      { name: "chrome", bridge: chrome },
      { name: "zotero", bridge: zotero },
    ]);
    const result = (await sources.call("get", { id: "z1" })) as { clip: { id: string; content: string } };
    expect(result.clip.id).toBe("z1");
    expect(result.clip.content).toBe("来自 Zotero");
  });

  it("overview 把两源的计数相加、时间范围取并集", async () => {
    const chromeOverview: OverviewResult = {
      total: 2,
      types: { web_clip: 2 },
      origins: { chrome: 2 },
      domains: [{ domain: "a.com", count: 2 }],
      timeRange: { from: 100, to: 200 },
    };
    const zoteroOverview: OverviewResult = {
      total: 3,
      types: { zotero_annotation: 3 },
      origins: { zotero: 3 },
      domains: [{ domain: "a.com", count: 1 }],
      timeRange: { from: 50, to: 400 },
    };
    const sources = new SourceSet([
      { name: "chrome", bridge: fakeBridge(() => chromeOverview) },
      { name: "zotero", bridge: fakeBridge(() => zoteroOverview) },
    ]);

    const result = (await sources.call("overview", {})) as OverviewResult;
    expect(result.total).toBe(5);
    expect(result.types).toEqual({ web_clip: 2, zotero_annotation: 3 });
    expect(result.origins).toEqual({ chrome: 2, zotero: 3 });
    expect(result.domains).toEqual([{ domain: "a.com", count: 3 }]);
    expect(result.timeRange).toEqual({ from: 50, to: 400 });
  });

  it("两端都没连上时给出可操作的报错", async () => {
    const sources = new SourceSet([
      { name: "chrome", bridge: fakeBridge(() => ({}), { connected: false }) },
      { name: "zotero", bridge: fakeBridge(() => ({}), { connected: false }) },
    ]);
    await expect(sources.call("search", { query: "x" })).rejects.toMatchObject({ code: "client_offline" });
  });

  it("多源时单源出错不影响另一源的结果", async () => {
    const chrome = fakeBridge(() => {
      throw new Error("boom");
    });
    const zotero = fakeBridge(() => ({ items: [summary("z1", 10)], total: 1 }));
    const sources = new SourceSet([
      { name: "chrome", bridge: chrome },
      { name: "zotero", bridge: zotero },
    ]);

    const result = (await sources.call("search", { query: "x" })) as { items: ClipSummary[] };
    expect(result.items.map((item) => item.id)).toEqual(["z1"]);
  });
});
