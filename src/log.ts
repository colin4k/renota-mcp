/**
 * 日志一律走 stderr。
 *
 * stdio 模式下 stdout 是 MCP 的 JSON-RPC 通道，往里写一个字节都会让客户端
 * 解析失败。所有诊断输出因此固定到 stderr。
 */

export function log(...parts: unknown[]): void {
  const time = new Date().toISOString().slice(11, 19);
  process.stderr.write(`[renota-mcp ${time}] ${parts.map(String).join(" ")}\n`);
}
