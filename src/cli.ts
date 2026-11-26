#!/usr/bin/env node
/**
 * renota-mcp 入口。
 *
 *   renota-mcp init            生成配置并打印配对 token，然后退出
 *   renota-mcp                 stdio 传输（Claude Desktop / Claude Code / DSH）
 *   renota-mcp --http          Streamable HTTP（Cursor 等）
 *   renota-mcp token           打印配对 token
 *   renota-mcp --port 9400     指定端口
 *
 * 两种传输都会同时起本地桥，供 Chrome 扩展与 Zotero 插件连接。
 */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { BridgeServer } from "./bridge/server.js";
import { SourceSet, type SourceDescriptor } from "./mcp/sources.js";
import { createMcpServer } from "./mcp/server.js";
import { createHttpMcpHandler } from "./transports/http.js";
import { loadOrCreateConfig, readTokens, configPath } from "./config.js";
import { log } from "./log.js";

const VERSION = "0.1.0";

interface Options {
  http: boolean;
  port?: number;
  token?: string;
  help: boolean;
  printToken: boolean;
  init: boolean;
}

function parseArgs(argv: string[]): Options {
  const options: Options = { http: false, help: false, printToken: false, init: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    switch (arg) {
      case "--http":
        options.http = true;
        break;
      case "--port": {
        const value = Number(argv[i + 1]);
        if (!Number.isInteger(value) || value <= 0 || value > 65535) {
          throw new Error("--port 需要 1–65535 之间的整数");
        }
        options.port = value;
        i += 1;
        break;
      }
      case "--token": {
        const value = argv[i + 1];
        if (!value) throw new Error("--token 需要一个值");
        options.token = value;
        i += 1;
        break;
      }
      case "token":
        options.printToken = true;
        break;
      case "init":
        options.init = true;
        break;
      case "-h":
      case "--help":
        options.help = true;
        break;
      default:
        if (!arg.startsWith("-")) break;
        throw new Error(`未知参数：${arg}`);
    }
  }
  return options;
}

function printHelp(): void {
  process.stdout.write(`renota-mcp ${VERSION} — 让 AI agent 读取本机 Renota 知识库（Chrome 扩展 + Zotero 插件）

用法：
  renota-mcp init             生成配置并打印配对 token（第一次用跑这个）
  renota-mcp                  以 stdio 传输运行（Claude Desktop / Claude Code / DSH）
  renota-mcp --http           以 Streamable HTTP 传输运行，监听 http://127.0.0.1:<port>/mcp
  renota-mcp token            打印配对 token（粘贴到扩展设置里）
  renota-mcp --port 9400      指定端口（默认 9320，被占用时自动 +1 试到 9329）

通用参数：
  --token <值>                覆盖配置文件里的 token
  -h, --help                  显示这段帮助

配置文件：${configPath()}
`);
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));

  if (options.help) {
    printHelp();
    return;
  }

  if (options.printToken) {
    const tokens = readTokens();
    if (!tokens.chrome && !tokens.zotero) {
      process.stdout.write("还没有配置文件，请先运行一次 renota-mcp 生成。\n");
      process.exitCode = 1;
      return;
    }
    process.stdout.write(`Chrome  ${tokens.chrome ?? "(无)"}\nZotero  ${tokens.zotero ?? "(无)"}\n`);
    return;
  }

  if (options.init) {
    const { config, created } = loadOrCreateConfig();
    const port = options.port ?? config.port;
    process.stdout.write(
      [
        created ? `已生成配置 ${configPath()}` : `配置已存在 ${configPath()}`,
        "",
        "Chrome 配对 token（贴进扩展设置「本地 Agent 访问」）：",
        `  ${config.token}`,
        `  Chrome 桥端口：${port}`,
        "",
        "Zotero 配对 token（贴进 Zotero 设置 → 睿记 → 本地 MCP 桥）：",
        `  ${config.zotero.token}`,
        `  Zotero 桥端口：${config.zotero.port}`,
        "",
        "接下来：",
        "  1. 打开 Renota 扩展设置，勾上「本地 Agent 访问」，端口与 token 填上面 Chrome 那组",
        "  2. 打开 Zotero 设置 → 睿记，勾上「本地 MCP 桥」，端口与 token 填上面 Zotero 那组",
        "  3. 把 renota-mcp 加进你的 AI 客户端（README 里有各家配置）",
        "",
        "启动服务：",
        "  renota-mcp               stdio 传输，给 Claude Desktop / Claude Code",
        `  renota-mcp --http        Streamable HTTP，http://127.0.0.1:${port}/mcp`,
        "",
      ].join("\n"),
    );
    return;
  }

  const { config, created } = loadOrCreateConfig();
  const token = options.token ?? config.token;

  if (created) {
    log("已生成配置文件", configPath());
    log("Chrome 配对 token（粘贴到扩展设置「本地 Agent 访问」里）：", token);
    log("Zotero 配对 token（粘贴到 Zotero 设置 → 睿记 → 本地 MCP 桥）：", config.zotero.token);
  }

  const servers: BridgeServer[] = [];
  const descriptors: SourceDescriptor[] = [];

  const chromeBridge = new BridgeServer({
    token,
    port: options.port ?? config.port,
    version: VERSION,
  });
  let port: number;
  try {
    port = await chromeBridge.start();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EADDRINUSE") {
      log(`端口被占用，换一个：renota-mcp --port ${(options.port ?? config.port) + 1}`);
    } else {
      log("启动本地桥失败", error);
    }
    process.exitCode = 1;
    return;
  }
  servers.push(chromeBridge);
  descriptors.push({ name: "chrome", bridge: chromeBridge });
  log(`Chrome 桥已就绪 http://127.0.0.1:${port}`);

  if (config.zotero.token) {
    const zoteroBridge = new BridgeServer({
      token: config.zotero.token,
      port: config.zotero.port,
      version: VERSION,
    });
    try {
      const zoteroPort = await zoteroBridge.start();
      servers.push(zoteroBridge);
      descriptors.push({ name: "zotero", bridge: zoteroBridge });
      log(`Zotero 桥已就绪 http://127.0.0.1:${zoteroPort}`);
    } catch (error) {
      // Zotero 桥起不来不该拖垮 Chrome：记一条日志，继续服务。
      log("Zotero 桥启动失败，先只服务 Chrome：", error instanceof Error ? error.message : error);
    }
  } else {
    log("配置里没有 zotero.token，暂不启用 Zotero 桥。删掉配置重新运行即可生成。");
  }

  const sources = new SourceSet(descriptors);

  if (options.http) {
    chromeBridge.setMcpHandler(createHttpMcpHandler(sources, VERSION));
    log(`MCP 地址：http://127.0.0.1:${port}/mcp（Streamable HTTP）`);
  } else {
    const server = createMcpServer(sources, VERSION);
    await server.connect(new StdioServerTransport());
    log("MCP 已通过 stdio 连接");
    // 客户端关掉 stdin 就是它退出了；不留孤儿进程占着端口。
    process.stdin.on("end", () => {
      void stopAll(servers).finally(() => process.exit(0));
    });
  }

  // 检查客户端是否真的连上，给一条明确的提示而不是让用户对着空工具发呆。
  setTimeout(() => {
    const health = sources.health();
    for (const source of health) {
      if (!source.connected) {
        log(
          source.name === "chrome"
            ? "提示：Chrome 扩展还没连上来。打开 Chrome，在 Renota 扩展设置里开启「本地 Agent 访问」并填入 token。"
            : "提示：Zotero 插件还没连上来。打开 Zotero → 设置 → 睿记，开启「本地 MCP 桥」并填入 token。",
        );
      }
    }
  }, 3000).unref();

  const shutdown = (signal: string): void => {
    log(`收到 ${signal}，关闭中`);
    void stopAll(servers).finally(() => process.exit(0));
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

/** 关掉所有桥；单个桥出错不影响其它桥。 */
async function stopAll(servers: BridgeServer[]): Promise<void> {
  await Promise.all(servers.map((server) => server.stop().catch(() => {})));
}

main().catch((error: unknown) => {
  log("启动失败", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
