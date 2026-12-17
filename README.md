# JS Reverse MCP

[English](README_en.md) · [39 个工具](docs/tool-reference.md) · [架构与设计](docs/design.md) · [从 4.x 升级](docs/migration-v5.md)

**面向 AI Agent 的浏览器 JavaScript 逆向取证与动态调试 MCP 服务。**

将 Chrome DevTools 能力重构为正交、低噪音、内置协议层反检测的逆向原语，让 Antigravity、Claude Code、Codex、Cursor 等客户端在真实浏览器中完成流量溯源、源码定位、断点调试与受控验证。

## 设计理念（AI-Native）

> **最高原则**：每一个工具、每一个参数、每一个返回字段，都必须能够解释它帮助 AI 作出了什么判断、避免了什么错误，或减少了哪一次不必要的调用。

- **机制与策略分离**：工具只提供正交的观测与控制原语并声明硬边界，不替模型硬编码逆向工作流。
- **渐进式取证**：数据读取统一遵循「列表筛选 → 有界详情 → 本地无损导出」，避免向模型上下文倾倒整包压缩脚本或大体积响应。
- **反检测优先**：底层基于 `@zhizhuodemao/patchright`（协议层隐身，可选 `--cloak` 指纹内核）；Network / WebSocket / Debugger 域均按需惰性激活，页面加载阶段不提前暴露调试信号。
- **诚实证据与状态契约**：明确区分“不存在”“未采集”“查询失败”与“已截断”；文本与 `structuredContent` 同源渲染；目标失效、参数冲突和副作用不确定性显式暴露，不静默降级。

## 能力全景

全部 [39 个工具](docs/tool-reference.md) 按四个正交能力域组织：

| 能力域             | 覆盖能力                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------- |
| **网络与协议取证** | HTTP 请求多维筛选与详情、Set-Cookie 变更溯源、Initiator 调用栈、WebSocket 连接与帧模式分析  |
| **源码定位与导出** | 跨外链 / 内联 / `eval` 脚本搜索、精确偏移与行段读取、原文/格式化无损导出                    |
| **动态调试与执行** | 代码 / XHR / DOM / 事件 / 异常五类断点、单步控制、暂停态作用域与隔离/主世界求值             |
| **环境与受控交互** | 多页与跨站 iframe 切换、真实输入与点击、预加载脚本注入、URL 屏蔽、设备仿真、Cookie/站点清理 |

## 快速开始

环境要求：[Node.js](https://nodejs.org/) **>= 22.12.0**、[Google Chrome](https://www.google.com/chrome/) 稳定版。

```bash
# Antigravity CLI
agy mcp add js-reverse -- npx -y js-reverse-mcp

# Claude Code
claude mcp add js-reverse -- npx -y js-reverse-mcp

# Codex
codex mcp add js-reverse -- npx -y js-reverse-mcp
```

<details>
<summary>通用 JSON 配置（Antigravity App / IDE、Cursor、VS Code）</summary>

将以下条目合并到客户端的 `mcpServers` 配置中：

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

VS Code 也可直接执行：

```bash
code --add-mcp '{"name":"js-reverse","command":"npx","args":["-y","js-reverse-mcp"]}'
```

</details>

## 运行模式与安全边界

- **浏览器实例**：默认启动独立持久化配置的系统 Chrome；可用 `--session work` 创建/复用命名持久化会话，追加 `--restore-session` 可恢复该配置上次打开的标签页和窗口，也可用 `--profile /path/to/profile` 指定独立配置目录；临时会话使用 `--isolated`；复用已有浏览器见 [连接现有 Chrome](docs/cdp-endpoint.md)。
- **权限与隔离**：仅调试已获授权的页面。文件读写默认不限制目录，生产使用建议追加 `--allowedRoots /path/to/workspace`（启用后同时禁止直接访问 `file:` 页面）。

**延伸文档**：[架构与运行契约](docs/design.md) · [CLI 启动参数](docs/tool-reference.md#cli-configuration) · [Patchright 反检测说明](docs/anti-detection-work.md) · [CloakBrowser 指纹方案](docs/cloak.md) · [模型 API 配置](docs/model-api-setup.md) · [本地开发与贡献](CONTRIBUTING.md)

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
