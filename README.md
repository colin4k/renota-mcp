# renota-mcp

[![M8ven Score](https://m8ven.ai/badge/mcp/colin4k-renota-mcp-kq27ma?v=2cde8a13459dd7954269667ed10a6acb)](https://m8ven.ai/mcp/colin4k-renota-mcp-kq27ma?s=readme)

A local [MCP](https://modelcontextprotocol.io) server that lets an AI agent read **your own Renota knowledge base** — the pages you clipped in Chrome and the annotations and notes you made in Zotero — without anything leaving your computer.

Renota's cloud MCP (`https://api.renota.app/mcp`) is for subscribers and only sees what has been synced. This one is the free path: it talks to the Chrome extension and the Zotero plugin over the loopback interface, so it works with a local-only library and needs no account, no API key and no upload. Either side can be closed; the server reads whichever is running.

```
AI client ──stdio/HTTP──▶ renota-mcp ──127.0.0.1:9320──▶ Chrome extension ──▶ IndexedDB
                          (your machine)  └──127.0.0.1:9331──▶ Zotero plugin  ──▶ SQLite
```

## Requirements

- Node.js 20 or newer
- Renota Chrome extension 1.1.0 or newer, with **Local agent access** turned on
- Renota Zotero plugin 1.1.0 or newer, with **Local MCP bridge** turned on (optional — this is where your PDF annotations and notes live)

## Quick start

1. Build it from source and install it as a local command. It is not on npm, so compile it once (Node 20+):

   ```bash
   git clone https://github.com/colin4k/renota-mcp ~/renota-mcp
   cd ~/renota-mcp
   npm install
   npm run build
   npm install -g .          # puts `renota-mcp` on your PATH
   ```

   Then run the setup once — it creates `~/.renota-mcp/config.json` and prints a pairing token:

   ```bash
   renota-mcp init
   ```

   > Prefer not to install globally? Run `node ~/renota-mcp/dist/cli.js init`, and use
   > `"command": "node"` with `"/Users/you/renota-mcp/dist/cli.js"` in every client config below.

   You will see something like:

   ```
   Chrome 配对 token（贴进扩展设置）:
     rmk_2Fq...
     Chrome 桥端口：9320
   Zotero 配对 token（贴进 Zotero 设置）:
     rmz_9xK...
     Zotero 桥端口：9331
   ```

2. Open the extension's settings, turn on **Local agent access**, paste the Chrome token, keep the port at `9320`, and press **Test connection**. It should say *Connected*.
   Then open Zotero → Settings → Renota, turn on **Local MCP bridge**, paste the Zotero token, keep the port at `9331`, and press **Refresh status**. Both are optional but each one only exposes its own library.

3. Add the server to your AI client (next section) and ask it something about your library:

   > What did I save about retrieval-augmented generation last month?

## Connect your AI client

### Claude Desktop

`~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "renota": {
      "command": "renota-mcp",
      "args": []
    }
  }
}
```

### Claude Code

```bash
claude mcp add renota -- renota-mcp
```

### Cursor

`~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "renota": {
      "command": "renota-mcp",
      "args": []
    }
  }
}
```

### Codex

`~/.codex/config.toml`:

```toml
[mcp_servers.renota]
command = "renota-mcp"
args = []
```

### Anything that speaks Streamable HTTP

```bash
renota-mcp --http --port 9320
# MCP endpoint: http://127.0.0.1:9320/mcp
```

## Tools

| Tool | What it does |
| --- | --- |
| `search_knowledge` | Full-text search (BM25 + RRF, Chinese-aware) over your clips. Filters: `type`, `origin`, `since`, `until`. |
| `get_clip` | Read one clip in full, including its surrounding context and tags. |
| `list_recent` | Most recently saved clips, newest first. |
| `knowledge_overview` | Totals by type, origin and domain, plus the time range of your library. |
| `bridge_status` | Diagnose the connection when something looks wrong. |

The server never generates answers itself — it returns your own material and lets the agent reason over it, so citations point at real clips.

## Security & privacy

- **Loopback only.** The server binds `127.0.0.1`. Nothing is reachable from your network.
- **Two independent checks.** Every request needs the pairing token (`Authorization: Bearer`), *and* an `Origin` header that is either absent (native clients such as Zotero) or starts with `chrome-extension://`. Browsers set `Origin` themselves, so a random web page cannot reach the port even if it guesses the token.
- **Outbound, not inbound.** The extension and the Zotero plugin poll the server; the server has no way to reach into the browser or into Zotero. Turning either switch off stops that side's traffic immediately.
- **No telemetry, no account, no upload.** The server only reads what the two clients hand it. Chrome data stays in the browser profile, Zotero data stays in its SQLite database.

The token lives in `~/.renota-mcp/config.json`, readable only by your user (mode `0600`). Delete that file to unpair; the extension then shows *offline* until you paste a new token.

## Options

| Flag | Meaning |
| --- | --- |
| `--http` | Also serve MCP over Streamable HTTP on `--port` |
| `--port <n>` | Preferred port for the Chrome bridge and for MCP over HTTP (default `9320`; falls back to the next 9 ports if taken). The Zotero bridge keeps its own port (`9331` by default) |
| `--token <t>` | Use this pairing token instead of the one in the config file |
| `renota-mcp token` | Print both pairing tokens (Chrome and Zotero) |

Environment variables: `RENOTA_MCP_HOME` (config directory), `RENOTA_MCP_PORT`, `RENOTA_MCP_TOKEN`.

The config file holds two pairs:

```json
{ "token": "rmk_…", "port": 9320, "zotero": { "token": "rmz_…", "port": 9331 } }
```

## Troubleshooting

**The extension or Zotero says "offline".** The server is not running, or the port does not match. Start it and press *Test connection* / *Refresh status* again. `curl http://127.0.0.1:9320/bridge/health` (Chrome) and `curl http://127.0.0.1:9331/bridge/health` (Zotero) answer without a token and report whether that side has attached.

**`extension_offline` from a tool call.** The MCP server is running but neither client is polling. Check the switch in the extension settings and in Zotero's Renota pane, and that both tokens match the ones the server printed. `bridge_status` shows which side is attached.

**Nothing comes back from search.** Searches are lexical. If the wording in your clips is very different from the query, try the key terms instead of a full sentence; `knowledge_overview` tells you whether the library is empty.

**Port already in use.** The server tries `9320`–`9329` for Chrome and `9331`–`9340` for Zotero, and logs the port each one settled on. If a port moves, set the same value in that client's settings.

## Development

```bash
npm install
npm run build
npm test          # bridge protocol tests
node scripts/smoke.mjs   # end-to-end: fake extension + real MCP handshake
```

The wire protocol lives in `src/bridge/protocol.ts` and is mirrored twice: in the extension at `contextflow/src/background/local-agent-protocol.ts` and in the Zotero plugin at `contextflow-zotero-src/src/core/mcp/bridge-protocol.ts`. Change all three together and bump `BRIDGE_PROTOCOL_VERSION`. The two bridges share it — only the port and token differ.

## License

MIT
