/**
 * Streamable HTTP 传输：无状态模式。
 *
 * 每个 POST 建一个 McpServer + transport，处理完即弃。工具本身无状态，
 * 数据全部经本地桥从 Chrome / Zotero 取，所以不需要会话保持；这也避免了
 * 长时间空闲的会话表。GET（服务器推送）不提供，返回 405。
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpServer } from "../mcp/server.js";
import type { SourceSet } from "../mcp/sources.js";
import { log } from "../log.js";

export function createHttpMcpHandler(
  sources: SourceSet,
  version: string,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST", "content-type": "application/json" });
      res.end(JSON.stringify({ error: "method_not_allowed" }));
      return;
    }

    const server = createMcpServer(sources, version);
    // 不传 sessionIdGenerator 即无状态模式（SDK 文档里写 undefined，等价）。
    const transport = new StreamableHTTPServerTransport({
      enableJsonResponse: true,
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (error) {
      log("http mcp error", error instanceof Error ? error.message : error);
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "internal_error" }));
      }
    } finally {
      res.on("close", () => {
        void transport.close().catch(() => {});
        void server.close().catch(() => {});
      });
    }
  };
}
