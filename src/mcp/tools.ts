/**
 * MCP 工具定义。与云端 MCP（`renota-cloud` 的 `/mcp`）保持同名同参，
 * 这样 Agent 的提示词和用户习惯可以在两边通用；差别只在数据源：
 * 这里读的是本机 Chrome 扩展与 Zotero 插件各自的本地知识库（谁在线读谁），
 * 不需要登录、不需要订阅。
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { BridgeError } from "../bridge/server.js";
import type { SourceSet } from "./sources.js";
import { CLIP_ORIGINS, CLIP_TYPES } from "../bridge/protocol.js";
import { log } from "../log.js";

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
};

function ok(payload: unknown): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
  };
}

function fail(error: unknown): ToolResult {
  const message =
    error instanceof BridgeError
      ? `${error.message}${
          error.code === "client_offline"
            ? ""
            : error.code === "extension_offline"
              ? "\n\n排错：1) Chrome 与 Zotero 是否在运行；2) 扩展的「本地 Agent 访问」、Zotero 的「本地 MCP 桥」是否开启；3) 两边的 token 是否与 ~/.renota-mcp/config.json 里的 chrome.token / zotero.token 一致。"
              : ""
        }`
      : error instanceof Error
        ? error.message
        : String(error);
  if (error instanceof BridgeError) {
    log(`tool error ${error.code}: ${error.message}`);
  } else {
    log("tool error", message);
  }
  return { content: [{ type: "text", text: message }], isError: true };
}

/**
 * 时间参数：`2026-01-31`、ISO 字符串或毫秒时间戳。
 * 返回毫秒；无法解析时返回 undefined（由调用方决定忽略还是报错）。
 */
export function parseTime(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return undefined;

  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);

  // 纯日期按本地零点算，避免 UTC 偏移把当天的条目挤到边界外。
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    const [, year, month, day] = dateOnly;
    return new Date(Number(year), Number(month) - 1, Number(day)).getTime();
  }

  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? undefined : parsed;
}

const timeValue = z
  .union([z.string(), z.number()])
  .optional()
  .describe("时间：`2026-01-31`、ISO 字符串或毫秒时间戳");

export function registerTools(server: McpServer, sources: SourceSet): void {
  server.registerTool(
    "search_knowledge",
    {
      title: "检索本地知识库",
      description:
        "在用户本机 Chrome 扩展与 Zotero 插件保存的知识库里做全文检索（中文按字、英文按词前缀）。" +
        "返回条目摘要与片段，不返回全文；需要完整正文时用 get_clip。检索无结果时可以换更少、更通用的关键词重试。",
      inputSchema: {
        query: z.string().min(1).describe("关键词或自然语言问题。停用词会被自动丢弃"),
        limit: z.number().int().min(1).max(50).optional().describe("返回条数，默认 10"),
        type: z.enum(CLIP_TYPES).optional().describe("只搜某类条目"),
        origin: z.enum(CLIP_ORIGINS).optional().describe("条目最初由哪个客户端创建"),
        since: timeValue,
        until: timeValue,
        match: z.enum(["all", "any"]).optional().describe("all 要求全部词出现（默认），any 任一即可"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const result = await sources.call("search", {
          query: args.query,
          limit: args.limit ?? 10,
          ...(args.type ? { type: args.type } : {}),
          ...(args.origin ? { origin: args.origin } : {}),
          ...(parseTime(args.since) !== undefined ? { since: parseTime(args.since) } : {}),
          ...(parseTime(args.until) !== undefined ? { until: parseTime(args.until) } : {}),
          ...(args.match ? { match: args.match } : {}),
        });
        return ok(result);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "get_clip",
    {
      title: "读取条目全文",
      description: "按 id 取一条知识库条目的完整正文、上下文、来源与标签。正文过长会被截断并标记 truncated。",
      inputSchema: {
        id: z.string().min(1).describe("条目 id，来自 search_knowledge / list_recent 的结果"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        return ok(await sources.call("get", { id: args.id }));
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "list_recent",
    {
      title: "最近保存的条目",
      description: "按更新时间倒序列出最近保存的条目。适合回答「我最近存了什么」，或在检索前先摸清知识库范围。",
      inputSchema: {
        limit: z.number().int().min(1).max(50).optional().describe("返回条数，默认 20"),
        before: timeValue.describe("只取这个时间之前更新的条目"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const before = parseTime(args.before);
        return ok(
          await sources.call("list", {
            limit: args.limit ?? 20,
            ...(before !== undefined ? { before } : {}),
          }),
        );
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "knowledge_overview",
    {
      title: "知识库概览",
      description: "条目总数、类型分布、来源域名 Top 8 与时间范围。用来判断知识库是否为空、主要存了什么。",
      inputSchema: {},
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        return ok(await sources.call("overview", {}));
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "bridge_status",
    {
      title: "本地桥连接状态",
      description:
        "排查用：返回 Chrome 扩展与 Zotero 插件各自是否已连上本地桥、最近一次心跳时间、端口。检索报错时先看这个。",
      inputSchema: {},
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      return ok({ sources: sources.health() });
    },
  );
}
