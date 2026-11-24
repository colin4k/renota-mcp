/**
 * 本地桥协议：Renota Chrome 扩展 ⇄ renota-mcp。
 *
 * 方向是**反向**的：扩展主动长轮询本服务（`GET /bridge/poll`）取命令，
 * 执行完再 `POST /bridge/reply` 回结果。这样 MCP 客户端那边是同步的
 * 请求/响应，而扩展侧不需要暴露任何端口，也不受 service worker 休眠影响
 * ——轮询请求本身就是保活。
 *
 * 协议保持最小：只读、无会话、一命令一响应。版本号用于将来扩展。
 */

export const BRIDGE_PROTOCOL_VERSION = 1;

export type BridgeOp = "ping" | "search" | "get" | "list" | "overview";

export interface BridgeCommand {
  id: string;
  op: BridgeOp;
  args: Record<string, unknown>;
}

export interface BridgeReply {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: { code: string; message: string };
}

/** 条目类型，与扩展 `KnowledgeClipType` 保持一致。 */
export const CLIP_TYPES = [
  "web_clip",
  "markdown_chunk",
  "generated_insight",
  "screen_clip",
  "book_clip",
  "book_chunk",
  "zotero_annotation",
  "zotero_note",
] as const;

export type ClipType = (typeof CLIP_TYPES)[number];

export const CLIP_ORIGINS = ["chrome", "zotero", "android"] as const;

export type ClipOrigin = (typeof CLIP_ORIGINS)[number];

/** 检索结果里的条目投影：够 agent 判断要不要读全文。 */
export interface ClipSummary {
  id: string;
  title: string;
  type: ClipType | string;
  origin?: ClipOrigin | string;
  domain?: string;
  url?: string;
  createdAt: number;
  updatedAt: number;
  snippet: string;
  tags: string[];
}

export interface ClipDetail extends ClipSummary {
  content: string;
  context?: { before?: string; after?: string };
  concepts?: string[];
  language?: string;
  document?: { id: string; name: string; headingPath?: string[] };
  /** 正文超过上限被截断时为 true。 */
  truncated?: boolean;
}

export interface SearchArgs {
  query: string;
  limit?: number;
  type?: ClipType;
  origin?: ClipOrigin;
  since?: number;
  until?: number;
  match?: "all" | "any";
}

export interface SearchResult {
  items: ClipSummary[];
  /** 严格匹配无结果、自动放宽到 any 时为 true。 */
  relaxed?: boolean;
  total?: number;
}

export interface ListArgs {
  limit?: number;
  before?: number;
}

export interface ListResult {
  items: ClipSummary[];
}

export interface OverviewResult {
  total: number;
  types: Record<string, number>;
  origins: Record<string, number>;
  domains: Array<{ domain: string; count: number }>;
  timeRange: { from: number | null; to: number | null };
}

export interface GetArgs {
  id: string;
}

export interface GetResult {
  clip: ClipDetail | null;
}
