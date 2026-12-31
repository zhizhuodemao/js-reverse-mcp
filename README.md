# JS Reverse MCP

[English](README_en.md) · [41 个工具](docs/tool-reference.md) · [架构与设计](docs/design.md) · [从 4.x 升级](docs/migration-v5.md)

[![js-reverse-mcp × 模真真](images/mozhenzhen-zh-2x1-js-reverse-mcp.jpg)](https://mozhenzhen.com/go/js-reverse-mcp)

🐼 **合作推荐：买 AI 别花冤枉钱！怕买贵？怕假模型？怕买错套餐或被坑？花钱前先查【模真真】**

- 🏷️ **怕买贵或选错套餐？【比价 · 套餐】** 1,970+ 模型 · 49 万+ 报价，API 中转、包月 Coding 套餐按用量划算度与 163 地区官方订阅/礼品卡同台算清。
- 🛡️ **怕买到掺假、降智模型？【验真 · 口碑】** 10,900+ 中转站 · 16.7 万+ 公开验真报告 + 画鹈鹕模型实测对比，看真实口碑、查套壳降智。
- 🧭 **怕买号踩坑或不知道怎么开？【买号 · 指南】** 2,500+ 号商 · 4.9 万+ 商品（成品号/代充/席位），看清价格保，另附主流 AI 开通与使用指南。
- 🎁 **想找免费额度或让 AI 助手直接查？【羊毛 · MCP】** 每日更新官方免费额度与公益站合集，收录 6,700+ AI 软件（含 5,400+ 开源），开放免密钥 MCP & Skill 一键接入。
- ⭐ **对用户全部免费 · 自己不卖任何 AI 服务，排名与验真只看数据** 👉 去查一查：[mozhenzhen.com](https://mozhenzhen.com/go/js-reverse-mcp)

---

**面向 AI Agent 的浏览器 JavaScript 逆向取证与动态调试 MCP 服务。**

将 Chrome DevTools 能力重构为正交、低噪音、内置协议层反检测的逆向原语，让 Antigravity、Claude Code、Codex、Cursor 等客户端在真实浏览器中完成流量溯源、源码定位、断点调试与受控验证。

## 设计理念（AI-Native）

> **最高原则**：每一个工具、每一个参数、每一个返回字段，都必须能够解释它帮助 AI 作出了什么判断、避免了什么错误，或减少了哪一次不必要的调用。

- **机制与策略分离**：工具只提供正交的观测与控制原语并声明硬边界，不替模型硬编码逆向工作流。
- **渐进式取证**：数据读取统一遵循「列表筛选 → 有界详情 → 本地无损导出」，避免向模型上下文倾倒整包压缩脚本或大体积响应。
- **反检测优先**：底层基于 `@zhizhuodemao/patchright`（协议层隐身，可选 `--cloak` 指纹内核）；Network / WebSocket / Debugger 域均按需惰性激活，页面加载阶段不提前暴露调试信号。
- **诚实证据与状态契约**：明确区分“不存在”“未采集”“查询失败”与“已截断”；文本与 `structuredContent` 同源渲染；目标失效、参数冲突和副作用不确定性显式暴露，不静默降级。

## 能力全景

全部 [41 个工具](docs/tool-reference.md) 按四个正交能力域组织：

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

- **浏览器实例**：默认启动独立持久化配置的系统 Chrome；临时会话可追加 `--isolated`；复用已有浏览器见 [连接现有 Chrome](docs/cdp-endpoint.md)。
- **后台操作**：追加 `--background` 后，新启动的 Chrome 窗口会最小化，可与 `--isolated` 组合使用。通过 `--browserUrl` 连接时保留现有窗口状态。后台新建或选择标签页时，MCP 的操作目标可以与屏幕上显示的标签页不同。需要接管时，调用 [`select_page`](docs/tool-reference.md#select_page) 并传入 `activate: true`。此模式与 `--cloak` 互斥。
- **权限与隔离**：仅调试已获授权的页面。文件读写默认不限制目录，生产使用建议追加 `--allowedRoots /path/to/workspace`（启用后同时禁止直接访问 `file:` 页面）。

**延伸文档**：[架构与运行契约](docs/design.md) · [CLI 启动参数](docs/tool-reference.md#cli-configuration) · [Patchright 反检测说明](docs/anti-detection-work.md) · [CloakBrowser 指纹方案](docs/cloak.md) · [本地开发与贡献](CONTRIBUTING.md)

## 许可证

[Apache-2.0](LICENSE)
