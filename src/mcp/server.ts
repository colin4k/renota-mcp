import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { SourceSet } from "./sources.js";
import { registerTools } from "./tools.js";

/**
 * 每个 MCP 连接一个实例。
 *
 * Streamable HTTP 用无状态模式（`sessionIdGenerator: undefined`），
 * 一个请求建一个 server，用完即弃；stdio 模式只需要一个。工具本身无状态，
 * 所有数据都经由本地桥从 Chrome / Zotero 拿，所以这样最省心。
 */
export function createMcpServer(sources: SourceSet, version: string): McpServer {
  const server = new McpServer(
    {
      name: "renota-mcp",
      version,
    },
    {
      instructions:
        "这是用户本机 Renota 知识库（Chrome 扩展保存的网页内容与 Zotero 的批注/笔记，两边的结果会合并）。" +
        "先 search_knowledge 找相关条目，再用 get_clip 读全文后作答。" +
        "引用内容时给出来源标题与 URL（如果有），并说明它来自网页还是 Zotero。不要编造知识库里没有的内容。",
    },
  );

  registerTools(server, sources);
  return server;
}
