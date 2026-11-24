import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BridgeServer } from "../bridge/server.js";
import { registerTools } from "./tools.js";

/**
 * 每个 MCP 连接一个实例。
 *
 * Streamable HTTP 用无状态模式（`sessionIdGenerator: undefined`），
 * 一个请求建一个 server，用完即弃；stdio 模式只需要一个。工具本身无状态，
 * 所有数据都经由本地桥从扩展拿，所以这样最省心。
 */
export function createMcpServer(bridge: BridgeServer, version: string): McpServer {
  const server = new McpServer(
    {
      name: "renota-mcp",
      version,
    },
    {
      instructions:
        "这是用户本机 Renota Chrome 扩展的知识库。先 search_knowledge 找相关条目，再用 get_clip 读全文后作答。" +
        "引用内容时给出来源标题与 URL（如果有）。不要编造知识库里没有的内容。",
    },
  );

  registerTools(server, bridge);
  return server;
}
