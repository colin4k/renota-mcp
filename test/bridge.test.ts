import { afterEach, describe, expect, it } from "vitest";
import { BridgeServer } from "../src/bridge/server.js";

const TOKEN = "rmk_test_token_1234567890";

let bridge: BridgeServer | null = null;

afterEach(async () => {
  if (bridge) {
    await bridge.stop();
    bridge = null;
  }
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function poll(port: number, token = TOKEN): Promise<unknown | null> {
  const response = await fetch(`http://127.0.0.1:${port}/bridge/poll`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (response.status === 204) return null;
  return response.json();
}

async function reply(port: number, body: unknown, token = TOKEN): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/bridge/reply`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("BridgeServer", () => {
  it("派发命令并把结果送回调用方", async () => {
    bridge = new BridgeServer({ token: TOKEN, port: 0, version: "test" });
    const port = await bridge.start();

    // 扩展挂起一个长轮询；稍等它真正入队，再发命令。
    const polled = poll(port);
    await wait(50);

    const pending = bridge.call("search", { query: "知识库" });
    const command = (await polled) as { id: string; op: string; args: Record<string, unknown> };

    expect(command.op).toBe("search");
    expect(command.args).toEqual({ query: "知识库" });

    const response = await reply(port, {
      id: command.id,
      ok: true,
      result: { items: [], total: 0 },
    });
    expect(response.status).toBe(200);
    expect(await pending).toEqual({ items: [], total: 0 });
  });

  it("命令在两个轮询之间入队时，等下一次轮询立刻派发", async () => {
    bridge = new BridgeServer({ token: TOKEN, port: 0, version: "test" });
    const port = await bridge.start();

    // 第一次轮询：建立「扩展在线」的事实，并回一个空结果。
    const first = poll(port);
    await wait(30);
    const firstCommand = bridge.call("ping", {});
    const command = (await first) as { id: string };
    await reply(port, { id: command.id, ok: true, result: "pong" });
    await firstCommand;

    // 此刻没有挂起的轮询，命令先入队。
    const pending = bridge.call("overview", {});
    await wait(30);

    // 下一次轮询应当马上拿到它。
    const next = (await poll(port)) as { id: string; op: string };
    expect(next.op).toBe("overview");
    await reply(port, { id: next.id, ok: true, result: { total: 1 } });
    expect(await pending).toEqual({ total: 1 });
  });

  it("token 不对时拒绝", async () => {
    bridge = new BridgeServer({ token: TOKEN, port: 0, version: "test" });
    const port = await bridge.start();

    const response = await fetch(`http://127.0.0.1:${port}/bridge/poll`, {
      headers: { authorization: "Bearer wrong" },
    });
    expect(response.status).toBe(401);
  });

  it("网页来源被拒绝", async () => {
    bridge = new BridgeServer({ token: TOKEN, port: 0, version: "test" });
    const port = await bridge.start();

    const response = await fetch(`http://127.0.0.1:${port}/bridge/poll`, {
      headers: { authorization: `Bearer ${TOKEN}`, origin: "https://evil.example" },
    });
    expect(response.status).toBe(403);
  });

  it("扩展未连接时立刻失败而不是等到超时", async () => {
    bridge = new BridgeServer({ token: TOKEN, port: 0, version: "test" });
    await bridge.start();

    await expect(bridge.call("search", { query: "x" })).rejects.toMatchObject({
      code: "extension_offline",
    });
  });

  it("扩展返回错误时把错误传上来", async () => {
    bridge = new BridgeServer({ token: TOKEN, port: 0, version: "test" });
    const port = await bridge.start();

    const polled = poll(port);
    await wait(30);
    const pending = bridge.call("get", { id: "nope" });
    const command = (await polled) as { id: string };

    await reply(port, {
      id: command.id,
      ok: false,
      error: { code: "not_found", message: "没有这条" },
    });
    await expect(pending).rejects.toMatchObject({ code: "not_found", message: "没有这条" });
  });

  it("健康检查不需要 token", async () => {
    bridge = new BridgeServer({ token: TOKEN, port: 0, version: "test" });
    const port = await bridge.start();

    const response = await fetch(`http://127.0.0.1:${port}/bridge/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, name: "renota-mcp" });
  });
});
