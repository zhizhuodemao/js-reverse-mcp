# JS Reverse MCP

[English](README_en.md) · [39 个工具](docs/tool-reference.md) · [从 4.x 升级](docs/migration-v5.md)

**为 AI 编码助手提供 JavaScript 逆向分析和动态调试能力的 MCP 服务。**

点击“保存”后，哪个函数发出了请求？你可以让 Claude Code、Codex 或 Cursor 在真实 Chrome 中追踪调用栈，定位到压缩脚本里的具体语句，再打断点检查当时的变量值。

## 快速开始

需要 [Node.js](https://nodejs.org/) **22.12.0 或更高版本**和 [Google Chrome](https://www.google.com/chrome/) 稳定版。按客户端选择一种接入方式。

| 客户端      | 在终端运行                                           |
| ----------- | ---------------------------------------------------- |
| Claude Code | `claude mcp add js-reverse -- npx -y js-reverse-mcp` |
| Codex       | `codex mcp add js-reverse -- npx -y js-reverse-mcp`  |

<details>
<summary>Cursor、VS Code 和其他客户端</summary>

Cursor 等使用 `mcpServers` 的客户端可合并以下配置。

```json
{
  "mcpServers": {
    "js-reverse": {
      "command": "npx",
      "args": ["-y", "js-reverse-mcp"]
    }
  }
}
```

VS Code 用户也可以在终端运行以下命令。

```bash
code --add-mcp '{"name":"js-reverse","command":"npx","args":["-y","js-reverse-mcp"]}'
```

</details>

重启客户端，确认 `js-reverse` 已连接。把下面的地址换成你有权调试的页面，发给 AI。

> 用 js-reverse 打开 `http://localhost:3000`，列出页面加载的 JavaScript。找出负责渲染首页的脚本，给出文件名、行号和判断依据。只读检查，不要修改页面。

## 输入 5，为什么得到 `tok-30`？

[仓库的 Chrome 测试](tests/e2e/mcp-e2e.e2e.ts) 把 `computeToken` 放在只有一行的 `bundle.js` 里。只知道行号，很难在压缩代码中找到具体的计算步骤。

| 要弄清的问题           | AI 可以怎样验证                                                                                                                                                                                            |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 计算发生在哪里？       | 用 [`search_in_sources`](docs/tool-reference.md#search_in_sources) 搜索 `computeToken`，把命中的脚本 ID 和偏移量交给 [`get_script_source`](docs/tool-reference.md#get_script_source)，读出函数附近的代码。 |
| 乘法之前的值是多少？   | 用 [`set_breakpoint`](docs/tool-reference.md#set_breakpoint) 在 `const step2=step1*2;` 处暂停。调用 `computeToken(5)` 后，[`get_paused_info`](docs/tool-reference.md#get_paused_info) 显示 `step1 = 15`。  |
| 最终结果与推断一致吗？ | 用 [`step`](docs/tool-reference.md#step) 执行乘法，再恢复运行。测试读到返回值 `tok-30`。                                                                                                                   |

因此，函数实际计算的是 `(5 + 10) × 2`，最后再加上前缀 `tok-`。

## 还可以查什么？

- **请求从哪里发出？** 从[网络请求](docs/tool-reference.md#list_network_requests)取得 `reqid`，查看[发起调用栈](docs/tool-reference.md#get_request_initiator)。采集开始前的调用栈无法补录。
- **某次操作触发了哪些消息？** 先[开始采集 WebSocket 连接](docs/tool-reference.md#list_websocket_connections)，再复现操作，按连接查看[收发帧](docs/tool-reference.md#get_websocket_messages)。
- **怎样保留完整证据？** 将[脚本源码](docs/tool-reference.md#save_script_source)或[请求与响应](docs/tool-reference.md#save_network_request)保存到本地，便于复查被截断的预览。

## 浏览器与文件权限

默认启动系统 Chrome，使用独立的持久化配置目录。需要临时会话时在启动参数中追加 `--isolated`。要使用已打开的浏览器，参见[连接现有 Chrome](docs/cdp-endpoint.md)。

**只调试已获授权的页面。** 客户端可以读取并修改浏览器数据。文件工具默认不限制本地路径，建议追加 `--allowedRoots /path/to/workspace`，将读写限制在指定的已有目录。启用后不能直接打开 `file:` 页面。

[调试状态与结果解读](docs/design.md) · [全部启动参数](docs/tool-reference.md#cli-configuration) · [Patchright](docs/anti-detection-work.md) · [CloakBrowser](docs/cloak.md) · [模型 API 配置](docs/model-api-setup.md) · [本地开发与测试](CONTRIBUTING.md)

## ☁️ 赞助 · Sponsored by IPWO

<p align="center">
  <a href="https://www.ipwo.net/?ref=githubmcp">
    <img src="images/ipwo-residential-proxy.png" alt="IPWO 住宅代理：稳定连接、全球节点、多协议支持" width="100%">
  </a>
</p>

IPWO 住宅代理支持灵活的代理配置，开发者可以根据不同任务选择相应的网络环境，用于网页访问、请求测试、地区化内容分析及自动化工作流。

对于涉及 JS 逆向、浏览器调试和 Web 网络分析的项目，住宅代理也可以作为网络环境的一种补充选择，帮助开发者更灵活地满足不同地区的访问与测试需求。

👉 [免费测试入口](https://www.ipwo.net/?ref=githubmcp)，9 折优惠码：`0204`

## ☁️ 赞助 · Sponsored by Infistar.cc 无限星河

<p align="center">
  <a href="https://www.infistar.cc/register?aff=JJXMRC86&amp;ref_source=link">
    <img src="images/infistar-model-api.png" alt="Infistar.cc 无限星河：一站式全球大模型 API 服务平台" width="100%">
  </a>
</p>

**js-reverse-mcp × Infistar.cc 无限星河｜全模型 API · 稳定驱动 AI 辅助调试**

感谢 Infistar.cc 无限星河赞助并为 js-reverse-mcp 提供模型服务支持！

- ⚡ **稳定承载复杂调试任务**：提供企业级高并发通道与多节点冗余，价格低至官方渠道 1 折，减少限流、429 和长任务断连问题。
- 🧠 **一个 API Key 接入主流模型**：支持 ChatGPT、Claude、Gemini、Kimi、GLM、DeepSeek 等模型，适配 Claude Code、Codex、Cursor 等 AI 编程工具。
- 🔎 **助力授权调试与安全研究**：适用于脚本检索、断点分析、网络请求追踪、调用栈检查和代码逻辑理解等多步骤任务。
- 📦 **项目用户专属福利**：通过 [专属推广链接](https://www.infistar.cc/register?aff=JJXMRC86&ref_source=link) 注册并完成首次调用，即可领取 5 美元等值测试额度 / 首充专属优惠。

定位：Claude Code / Codex 模型 API 配置支持。

## 许可证

[Apache-2.0](LICENSE)
