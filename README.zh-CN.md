# renota-mcp

一个跑在**你自己电脑上**的 [MCP](https://modelcontextprotocol.io) 服务器，让你的 AI Agent 能读**你自己的 Renota 知识库**——从网页、Zotero、安卓 app 里存下来的那些片段——而数据一步都不离开这台机器。

Renota 的云端 MCP（`https://api.renota.app/mcp`）是给订阅用户的，只能看到已经同步上去的内容。这个是免费通道：它通过本机回环地址和 Chrome 扩展对话，所以知识只存在本地也能用，不需要账号、不需要 API key、不上传任何东西。

```
AI 客户端  ──stdio/HTTP──▶  renota-mcp  ──127.0.0.1──▶  Chrome 扩展  ──▶  IndexedDB
                             （你的电脑）
```

[English README](./README.md)

## 前置条件

- Node.js 20 或更高
- Renota Chrome 扩展 1.1.0 或更高，且已在设置里打开「本地 Agent 访问」

## 三步接入

1. 从源码构建并装成本机命令。它还没有发布到 npm，所以要自己编译一次（Node 20+）：

   ```bash
   git clone https://github.com/colin4k/renota-mcp ~/renota-mcp
   cd ~/renota-mcp
   npm install
   npm run build
   npm install -g .          # 让 renota-mcp 成为全局命令
   ```

   然后跑一次初始化，生成 `~/.renota-mcp/config.json` 并打印配对 token：

   ```bash
   renota-mcp init
   ```

   > 不想全局安装，就用绝对路径跑：`node ~/renota-mcp/dist/cli.js init`。
   > 之后所有客户端配置里的 `renota-mcp` 也相应换成 `node` + `/Users/you/renota-mcp/dist/cli.js`。

   ```
   [renota-mcp] 配对 token（粘贴到扩展设置「本地 Agent 访问」里）： rmk_2Fq...
   [renota-mcp] bridge listening on http://127.0.0.1:9320
   ```

2. 打开扩展设置，勾上「本地 Agent 访问」，把 token 粘进去，端口保持 `9320`，点「测试连接」。显示「已连接」就对了。

3. 把服务器加进 AI 客户端（见下一节），然后问它：

   > 我上个月存的关于检索增强生成的笔记都讲了什么？

## 接入 AI 客户端

### Claude Desktop

`~/Library/Application Support/Claude/claude_desktop_config.json`（macOS）或 `%APPDATA%\Claude\claude_desktop_config.json`（Windows）：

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

`~/.cursor/mcp.json`：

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

`~/.codex/config.toml`：

```toml
[mcp_servers.renota]
command = "renota-mcp"
args = []
```

### 支持 Streamable HTTP 的客户端

```bash
renota-mcp --http --port 9320
# MCP 地址：http://127.0.0.1:9320/mcp
```

## 工具

| 工具 | 作用 |
| --- | --- |
| `search_knowledge` | 全文检索（BM25 + RRF，中文分词）。可过滤 `type`、`origin`、`since`、`until` |
| `get_clip` | 读一条完整的片段，含上下文与标签 |
| `list_recent` | 最近保存的条目，新的在前 |
| `knowledge_overview` | 按类型、来源、域名的统计，以及整个库的时间范围 |
| `bridge_status` | 连不上时用来诊断 |

服务器自己不生成答案——它只交出你自己的材料，让 agent 在上面推理，这样引用都指得回真实条目。

## 安全与隐私

- **只监听本机。** 绑定 `127.0.0.1`，局域网里访问不到。
- **两道独立校验。** 每个请求既要配对 token（`Authorization: Bearer`），`Origin` 还必须缺失或以 `chrome-extension://` 开头。`Origin` 由浏览器写入，网页伪造不了——所以哪怕 token 泄露，普通网页也打不到这个端口。
- **是扩展连出去，不是服务器连进来。** 服务器没有任何渠道主动联系浏览器。设置里关掉开关，流量立刻停。
- **没有遥测、没有账号、没有上传。** 服务器只读扩展递过来的东西，知识库始终留在你的浏览器配置里。

token 存在 `~/.renota-mcp/config.json`，权限 `0600`，只有你自己能读。删掉这个文件即解除配对；扩展会一直显示离线，直到你贴一个新的 token。

## 参数

| 参数 | 含义 |
| --- | --- |
| `--http` | 同时在 `--port` 上提供 Streamable HTTP 的 MCP |
| `--port <n>` | 首选端口（默认 `9320`；被占用时依次试后面 9 个） |
| `--token <t>` | 用这个 token，而不是配置文件里的 |
| `renota-mcp init` | 生成配置并打印配对 token，然后退出 |
| `renota-mcp token` | 打印当前配对 token |

环境变量：`RENOTA_MCP_HOME`（配置目录）、`RENOTA_MCP_PORT`、`RENOTA_MCP_TOKEN`。

## 排错

**扩展显示离线。** 服务器没跑，或者端口对不上。启动后重新点一次「测试连接」。`curl http://127.0.0.1:9320/bridge/health` 不需要 token，能同时告诉你服务器在不在、扩展接上没有。

**工具调用返回 `extension_offline`。** MCP 服务器在跑，但扩展没在轮询。检查扩展里那个开关，以及 token 是否和服务器打印的一致。

**搜索搜不到东西。** 检索是词法的。如果片段里的说法和你的问法差太远，试试关键词而不是整句话；`knowledge_overview` 能告诉你库是不是空的。

**端口被占用。** 服务器从 `9320` 开始依次试到 `9329`，并会把最终端口打进日志。如果换了端口，扩展设置里也要改成同一个。

## 开发

```bash
npm install
npm run build
npm test                 # 桥接协议测试
node scripts/smoke.mjs   # 端到端：假扩展 + 真实 MCP 握手
```

线协议在 `src/bridge/protocol.ts`，扩展侧有一份镜像：`contextflow/src/background/local-agent-protocol.ts`。两边要一起改，并升 `BRIDGE_PROTOCOL_VERSION`。

## 许可证

MIT
