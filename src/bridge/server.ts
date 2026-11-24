/**
 * 本地桥服务：扩展长轮询取命令，执行完回结果。
 *
 * 只监听 127.0.0.1。鉴权两道：
 * 1. `Authorization: Bearer <token>` —— 扩展与服务共享的配对秘密；
 * 2. `Origin` 必须是 `chrome-extension://` 或没有（本地 curl / agent）。
 *    网页的 Origin 由浏览器写入、脚本无法伪造，所以这能挡住"任意网页
 *    访问 localhost 端口"的常见攻击面。
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";
import {
  BRIDGE_PROTOCOL_VERSION,
  type BridgeCommand,
  type BridgeOp,
  type BridgeReply,
} from "./protocol.js";
import { log } from "../log.js";

/** 扩展每次长轮询挂起的时间；到点返回 204 让扩展立刻重连。 */
const POLL_HOLD_MS = 25_000;
/** 命令从入队到扩展回结果的容忍时间。检索大库可能慢，给足。 */
const REPLY_TIMEOUT_MS = 30_000;
/** 请求体上限：只收 JSON 命令和结果，1MB 绰绰有余。 */
const MAX_BODY_BYTES = 1024 * 1024;

interface WaitingPoll {
  res: ServerResponse;
  origin: string | undefined;
  timer: NodeJS.Timeout;
}

interface WaitingReply {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class BridgeError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "BridgeError";
  }
}

function corsHeaders(origin: string | undefined): Record<string, string> {
  return origin ? { "access-control-allow-origin": origin } : {};
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  origin?: string | undefined,
): void {
  if (res.headersSent || res.writableEnded) return;
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    ...corsHeaders(origin),
  });
  res.end(text);
}

function tokenEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true; // curl / Node 客户端
  return origin.startsWith("chrome-extension://");
}

async function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new BridgeError("payload_too_large", "请求体超过 1MB"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export interface BridgeServerOptions {
  token: string;
  host?: string;
  port?: number;
  version: string;
}

export class BridgeServer {
  private readonly token: string;
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly version: string;

  private server: ReturnType<typeof createServer> | null = null;
  private port = 0;

  /** 挂起中的长轮询，按到达顺序派发命令。 */
  private readonly polls: WaitingPoll[] = [];
  /** 已发出、等待扩展回结果的命令。 */
  private readonly replies = new Map<string, WaitingReply>();
  /** 还没被扩展领走的命令。 */
  private readonly queue: BridgeCommand[] = [];

  private lastSeenAt = 0;
  /** `/mcp`（Streamable HTTP）由外部注入的处理函数。 */
  private mcpHandler: ((req: IncomingMessage, res: ServerResponse) => Promise<void>) | null = null;

  constructor(options: BridgeServerOptions) {
    this.token = options.token;
    this.host = options.host ?? "127.0.0.1";
    this.requestedPort = options.port ?? 9320;
    this.version = options.version;
  }

  get boundPort(): number {
    return this.port;
  }

  get connected(): boolean {
    return Date.now() - this.lastSeenAt < POLL_HOLD_MS * 2;
  }

  get lastSeen(): number {
    return this.lastSeenAt;
  }

  setMcpHandler(handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>): void {
    this.mcpHandler = handler;
  }

  /**
   * 起监听。默认端口被占用时依次 +1 试十个 —— 扩展端也按同一段端口探测，
   * 所以漂移是透明的；HTTP 模式的客户端则需要按启动日志里的实际地址配置。
   */
  async start(): Promise<number> {
    const candidates =
      this.requestedPort === 0
        ? [0]
        : Array.from({ length: 10 }, (_, index) => this.requestedPort + index);

    let lastError: unknown = null;
    for (const port of candidates) {
      const server = createServer((req, res) => {
        void this.handle(req, res).catch((error: unknown) => {
          log("bridge error", error instanceof Error ? error.message : error);
          if (!res.headersSent) sendJson(res, 500, { error: "internal_error" });
        });
      });

      try {
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(port, this.host, () => {
            server.off("error", reject);
            resolve();
          });
        });
      } catch (error) {
        lastError = error;
        if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") continue;
        throw error;
      }

      this.server = server;
      this.port = (server.address() as AddressInfo).port;
      log(`bridge listening on http://${this.host}:${this.port}`);
      return this.port;
    }

    throw lastError ?? new Error("没有可用端口");
  }

  async stop(): Promise<void> {
    for (const poll of this.polls.splice(0)) {
      clearTimeout(poll.timer);
      poll.res.writeHead(204).end();
    }
    for (const [id, reply] of this.replies) {
      clearTimeout(reply.timer);
      reply.reject(new BridgeError("shutdown", "服务已关闭"));
      this.replies.delete(id);
    }
    this.queue.length = 0;
    await new Promise<void>((resolve) => {
      if (!this.server) return resolve();
      this.server.close(() => resolve());
      this.server = null;
    });
  }

  /**
   * 向扩展发一条命令并等结果。
   * 扩展不在线时立刻失败，不做无谓的重试——MCP 客户端自己会重试。
   */
  call(op: BridgeOp, args: Record<string, unknown> = {}): Promise<unknown> {
    if (!this.connected) {
      return Promise.reject(
        new BridgeError(
          "extension_offline",
          "没有连上 Renota Chrome 扩展。请打开 Chrome 并确认扩展设置里已开启「本地 Agent 访问」。",
        ),
      );
    }

    const command: BridgeCommand = { id: randomUUID(), op, args };
    const result = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.replies.delete(command.id);
        reject(new BridgeError("timeout", `扩展在 ${REPLY_TIMEOUT_MS / 1000}s 内没有返回结果（${op}）`));
      }, REPLY_TIMEOUT_MS);
      this.replies.set(command.id, { resolve, reject, timer });
    });

    // 调用方可能已经放弃等待（或服务在关闭），这里挂一个空 catch，
    // 避免 Node 把它报成 unhandled rejection。
    result.catch(() => {});

    this.queue.push(command);
    this.dispatch();
    return result;
  }

  private dispatch(): void {
    while (this.queue.length > 0 && this.polls.length > 0) {
      const command = this.queue.shift()!;
      const poll = this.polls.shift()!;
      clearTimeout(poll.timer);
      this.lastSeenAt = Date.now();
      try {
        sendJson(poll.res, 200, command, poll.origin);
      } catch (error) {
        log("派发命令失败", error instanceof Error ? error.message : error);
      }
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", `http://${this.host}:${this.port || 9320}`);
    const origin = req.headers.origin;

    if (req.method === "OPTIONS") {
      // 预检：只对扩展放行。网页发起的跨域请求会在这里被挡掉。
      if (!isAllowedOrigin(origin)) {
        sendJson(res, 403, { error: "origin_not_allowed" });
        return;
      }
      res.writeHead(204, {
        "access-control-allow-origin": origin ?? "*",
        "access-control-allow-headers": "authorization, content-type",
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-max-age": "600",
      });
      res.end();
      return;
    }

    if (url.pathname === "/bridge/health") {
      sendJson(res, 200, {
        ok: true,
        name: "renota-mcp",
        version: this.version,
        protocol: BRIDGE_PROTOCOL_VERSION,
        connected: this.connected,
      });
      return;
    }

    if (url.pathname === "/mcp" && this.mcpHandler) {
      await this.mcpHandler(req, res);
      return;
    }

    if (!url.pathname.startsWith("/bridge/")) {
      sendJson(res, 404, { error: "not_found" });
      return;
    }

    if (!isAllowedOrigin(origin)) {
      sendJson(res, 403, { error: "origin_not_allowed" });
      return;
    }

    const authorization = req.headers.authorization ?? "";
    const token = authorization.replace(/^Bearer\s+/i, "").trim();
    if (!token || !tokenEqual(token, this.token)) {
      sendJson(res, 401, { error: "invalid_token" });
      return;
    }

    if (url.pathname === "/bridge/poll" && req.method === "GET") {
      this.handlePoll(res, origin);
      return;
    }

    if (url.pathname === "/bridge/reply" && req.method === "POST") {
      await this.handleReply(req, res);
      return;
    }

    sendJson(res, 404, { error: "not_found" });
  }

  private handlePoll(res: ServerResponse, origin: string | undefined): void {
    this.lastSeenAt = Date.now();

    const poll: WaitingPoll = {
      res,
      origin,
      timer: setTimeout(() => {
        const index = this.polls.indexOf(poll);
        if (index >= 0) this.polls.splice(index, 1);
        // 204 告诉扩展「没有命令」，它应立刻再发一次轮询。
        if (!res.writableEnded && !res.headersSent) {
          res.writeHead(204, { "cache-control": "no-store", ...corsHeaders(origin) });
          res.end();
        }
      }, POLL_HOLD_MS),
    };
    this.polls.push(poll);
    this.dispatch();

    // 客户端断开时清掉，避免把命令发给一个已经关掉的响应。
    res.on("close", () => {
      clearTimeout(poll.timer);
      const index = this.polls.indexOf(poll);
      if (index >= 0) this.polls.splice(index, 1);
    });
  }

  private async handleReply(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body: unknown;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      sendJson(res, 400, { error: "invalid_json" });
      return;
    }

    if (typeof body !== "object" || body === null) {
      sendJson(res, 400, { error: "invalid_body" });
      return;
    }

    const reply = body as Partial<BridgeReply>;
    if (typeof reply.id !== "string") {
      sendJson(res, 400, { error: "missing_id" });
      return;
    }

    const waiter = this.replies.get(reply.id);
    if (!waiter) {
      // 超时之后才到（或重复回包），不算错误，扩展侧记一条日志即可。
      sendJson(res, 200, { ok: true, ignored: true });
      return;
    }

    this.replies.delete(reply.id);
    clearTimeout(waiter.timer);
    this.lastSeenAt = Date.now();

    if (reply.ok) {
      waiter.resolve(reply.result ?? null);
    } else {
      waiter.reject(
        new BridgeError(reply.error?.code ?? "extension_error", reply.error?.message ?? "扩展返回了错误"),
      );
    }
    sendJson(res, 200, { ok: true });
  }
}
