#!/usr/bin/env node
/**
 * 端到端冒烟：起真实的 MCP server（HTTP 模式），一边扮扩展长轮询，
 * 一边用 JSON-RPC 走完 initialize → tools/list → tools/call。
 *
 *   npm run build && node scripts/smoke.mjs
 *
 * 不连 Chrome，扩展侧返回固定假数据；验证的是协议与串联，不是检索质量。
 */

import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = Number(process.env.RENOTA_SMOKE_PORT || 9411);
const BASE = `http://127.0.0.1:${PORT}`;
const HOME = mkdtempSync(join(tmpdir(), "renota-mcp-smoke-"));

const now = Date.now();
const sampleClip = {
  id: "clip_smoke_1",
  title: "检索增强生成笔记",
  type: "web_clip",
  origin: "chrome",
  domain: "example.com",
  url: "https://example.com/rag",
  createdAt: now - 3600_000,
  updatedAt: now - 60_000,
  snippet: "……把检索到的片段拼进提示词，再让模型基于这些片段作答……",
  tags: ["rag", "笔记"],
};

function startServer() {
  const child = spawn(process.execPath, ["dist/cli.js", "--http", "--port", String(PORT)], {
    env: { ...process.env, RENOTA_MCP_HOME: HOME },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr.on("data", (chunk) => process.stderr.write(chunk));
  return child;
}

async function waitForHealth(timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/bridge/health`);
      if (res.ok) return;
    } catch {
      // 还没起来
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("server 没有在预期时间内起来");
}

/** 扮扩展：持续长轮询，按 op 返回假数据。 */
async function runFakeExtension(stopSignal) {
  const token = (await import("node:fs")).readFileSync(join(HOME, "config.json"), "utf8");
  const bearer = JSON.parse(token).token;

  while (!stopSignal.stopped) {
    let res;
    try {
      res = await fetch(`${BASE}/bridge/poll`, {
        headers: { authorization: `Bearer ${bearer}` },
      });
    } catch {
      return;
    }
    if (res.status === 204) continue;
    if (!res.ok) {
      await new Promise((r) => setTimeout(r, 300));
      continue;
    }

    const command = await res.json();
    let payload;
    switch (command.op) {
      case "search":
        payload = { ok: true, result: { items: [sampleClip], total: 1 } };
        break;
      case "get":
        payload = {
          ok: true,
          result: {
            clip: {
              ...sampleClip,
              content: "完整正文：检索增强生成（RAG）把外部知识检索结果拼进提示词……",
              concepts: ["RAG"],
            },
          },
        };
        break;
      case "list":
        payload = { ok: true, result: { items: [sampleClip] } };
        break;
      case "overview":
        payload = {
          ok: true,
          result: {
            total: 1,
            types: { web_clip: 1 },
            origins: { chrome: 1 },
            domains: [{ domain: "example.com", count: 1 }],
            timeRange: { from: sampleClip.createdAt, to: sampleClip.updatedAt },
          },
        };
        break;
      default:
        payload = { ok: true, result: null };
    }

    await fetch(`${BASE}/bridge/reply`, {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      body: JSON.stringify({ id: command.id, ...payload }),
    });
  }
}

let nextId = 1;
async function rpc(method, params) {
  const response = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, ...(params ? { params } : {}) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${text}`);
  return JSON.parse(text);
}

const failures = [];
function check(name, condition, detail) {
  if (condition) {
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(name);
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

async function main() {
  const server = startServer();
  const stopSignal = { stopped: false };

  try {
    await waitForHealth();
    const extension = runFakeExtension(stopSignal);

    console.log("handshake");
    const init = await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "smoke", version: "1.0.0" },
    });
    check("initialize 返回 serverInfo", init.result?.serverInfo?.name === "renota-mcp", JSON.stringify(init));

    // 等扩展真正挂上轮询，否则第一次工具调用会报 offline。
    await new Promise((r) => setTimeout(r, 200));

    console.log("tools");
    const list = await rpc("tools/list");
    const names = (list.result?.tools ?? []).map((tool) => tool.name);
    for (const expected of ["search_knowledge", "get_clip", "list_recent", "knowledge_overview"]) {
      check(`有 ${expected}`, names.includes(expected), names.join(","));
    }

    console.log("calls");
    const search = await rpc("tools/call", {
      name: "search_knowledge",
      arguments: { query: "检索增强" },
    });
    const searchPayload = JSON.parse(search.result?.content?.[0]?.text ?? "{}");
    check("search 返回条目", searchPayload.items?.[0]?.id === sampleClip.id, JSON.stringify(searchPayload));

    const detail = await rpc("tools/call", {
      name: "get_clip",
      arguments: { id: sampleClip.id },
    });
    const detailPayload = JSON.parse(detail.result?.content?.[0]?.text ?? "{}");
    check("get_clip 返回正文", Boolean(detailPayload.clip?.content), JSON.stringify(detailPayload));

    const overview = await rpc("tools/call", { name: "knowledge_overview", arguments: {} });
    const overviewPayload = JSON.parse(overview.result?.content?.[0]?.text ?? "{}");
    check("overview 返回总数", overviewPayload.total === 1, JSON.stringify(overviewPayload));

    stopSignal.stopped = true;
    await extension;
  } finally {
    server.kill("SIGTERM");
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} 项失败：${failures.join(", ")}`);
    process.exitCode = 1;
  } else {
    console.log("\n全部通过");
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
