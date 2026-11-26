/**
 * 本地配置：配对 token 与端口。
 *
 * token 是客户端和服务之间唯一的共享秘密。首次运行自动生成并写到
 * `~/.renota-mcp/config.json`（0600），用户把同一个 token 粘贴到扩展设置里。
 * 环境变量 `RENOTA_MCP_TOKEN` 可以覆盖，方便容器或临时调试。
 *
 * 两个客户端各用一个桥、各有一份 token：
 *   - `token` / `port`：Chrome 扩展（默认 9320）；
 *   - `zotero.token` / `zotero.port`：Zotero 插件（默认 9331）。
 * Zotero 的 token 也在 init 时生成，用户把它粘进 Zotero 的设置面板。
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

export interface ZoteroConfig {
  token: string;
  port: number;
}

export interface FileConfig {
  token: string;
  port: number;
  zotero: ZoteroConfig;
  createdAt: string;
}

const DEFAULT_PORT = 9320;
const DEFAULT_ZOTERO_PORT = 9331;
/** Zotero 桥的起始端口：被占用时同 Chrome 桥一样往后 +1 试十个。 */
export const ZOTERO_PORT_SCAN = 10;

export function configDir(): string {
  return process.env["RENOTA_MCP_HOME"] ?? join(homedir(), ".renota-mcp");
}

export function configPath(): string {
  return join(configDir(), "config.json");
}

function randomToken(): string {
  return `rmk_${randomBytes(24).toString("base64url")}`;
}

function randomZoteroToken(): string {
  return `rmz_${randomBytes(24).toString("base64url")}`;
}

function normalizeZotero(raw: unknown): ZoteroConfig {
  const value = (raw && typeof raw === "object" ? raw : {}) as Partial<ZoteroConfig>;
  return {
    token: typeof value.token === "string" ? value.token : "",
    port:
      typeof value.port === "number" && value.port > 0 && value.port <= 65535 ? value.port : DEFAULT_ZOTERO_PORT,
  };
}

function writeConfig(config: FileConfig): void {
  mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  const path = configPath();
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // Windows 上 chmod 基本是空操作，失败不影响使用。
  }
}

/**
 * 读取配置；不存在时生成一份。
 *
 * 生成的 token 会在启动日志里打印一次，用户据此在扩展里完成配对。
 */
export function loadOrCreateConfig(): { config: FileConfig; created: boolean } {
  const path = configPath();
  if (existsSync(path)) {
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<FileConfig>;
      if (typeof parsed.token === "string" && parsed.token.length >= 16) {
        const zotero = normalizeZotero(parsed.zotero);
        const config: FileConfig = {
          token: parsed.token,
          port: typeof parsed.port === "number" && parsed.port > 0 ? parsed.port : DEFAULT_PORT,
          zotero,
          createdAt: parsed.createdAt ?? new Date().toISOString(),
        };
        // 老版本配置文件没有 zotero 段：补一份并回写，否则 Zotero 桥永远起不来。
        if (!zotero.token) {
          config.zotero = {
            token: process.env["RENOTA_MCP_ZOTERO_TOKEN"] || randomZoteroToken(),
            port: zotero.port,
          };
          writeConfig(config);
        }
        return { config, created: false };
      }
    } catch {
      // 文件坏了就当不存在，重新生成一份。token 轮换后扩展要重新配对。
    }
  }

  const config: FileConfig = {
    token: process.env["RENOTA_MCP_TOKEN"] || randomToken(),
    port: Number(process.env["RENOTA_MCP_PORT"] || DEFAULT_PORT),
    zotero: {
      token: process.env["RENOTA_MCP_ZOTERO_TOKEN"] || randomZoteroToken(),
      port: Number(process.env["RENOTA_MCP_ZOTERO_PORT"] || DEFAULT_ZOTERO_PORT),
    },
    createdAt: new Date().toISOString(),
  };
  writeConfig(config);
  return { config, created: true };
}

/** 只读地看当前 token，用于 `renota-mcp token` 之类的小命令。 */
export function readTokens(): { chrome: string | null; zotero: string | null } {
  const path = configPath();
  if (!existsSync(path)) return { chrome: null, zotero: null };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<FileConfig>;
    return {
      chrome: typeof parsed.token === "string" ? parsed.token : null,
      zotero: typeof parsed.zotero?.token === "string" ? parsed.zotero.token : null,
    };
  } catch {
    return { chrome: null, zotero: null };
  }
}

export function readToken(): string | null {
  const path = configPath();
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<FileConfig>;
    return typeof parsed.token === "string" ? parsed.token : null;
  } catch {
    return null;
  }
}
