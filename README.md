# JS Reverse MCP

[English](README_en.md) | 中文

AI-first / AI-native 的 JavaScript 逆向工程 MCP Server，让你的 AI 编码助手（如 Claude、Cursor、Copilot）能够像分析师一样持续调试、定位、保存和复盘网页中的 JavaScript 行为。

它不是把 Chrome DevTools API 原样搬给模型，而是把脚本、断点、网络、WebSocket、浏览器状态和本地文件 I/O 重新组织成适合 AI Agent 连续推理和操作的工具。反检测是其中一部分能力：默认使用为本 MCP 重新编译发布、独立维护的 [Patchright fork](https://github.com/zhizhuodemao/patchright-mcp) 提供协议层 stealth，对强反爬站点可选启用 [CloakBrowser](https://github.com/CloakHQ/CloakBrowser) 源码层指纹模式。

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

## 多轮调用时怎么读结果

后续调用从 `structuredContent.data` 取值。`summary` 和文本用于展示。`ok` 为 `false` 时查看 `error.code` 与 `error.retryable`。输入校验也可能直接返回 JSON-RPC 错误。

| 要判断什么               | 看哪些字段                                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 当前操作还指向原目标吗？ | `pageIdx`、`frameIdx` 是快照索引。出现 `frameSelectionInvalidated: true` 后需要重新选择有效帧。`frameIndex` 在调试时指调用栈，在 WebSocket 工具中指消息帧。  |
| 搜索覆盖了哪些脚本？     | 看 `searchedScripts` 和 `failedScripts`。`totalMatches` 统计命中行数。取命中项的 `scriptId` 和 `offset` 读原文，或用其 `lineNumber`、`columnNumber` 设断点。 |
| 空列表能说明没有流量吗？ | HTTP 从挂接时开始记录，请求发起栈和 WebSocket 按需启动。`captureJustStarted` 表示本次调用才开始采集 WebSocket。                                              |
| 求值失败后能直接重试吗？ | 超时或保存失败时，页面可能已被修改。未确认覆盖已有文件通常会在执行前拦截。指定 `outputFile` 却返回 `undefined` 时，脚本已执行，文件保持原状。                |

[设计与运行时边界](docs/design.md) 说明目标生命周期、限制和副作用。[自动生成的工具参考](docs/tool-reference.md) 列出各工具的参数和返回字段。

## 专用 Patchright fork

默认依赖为本 MCP 独立维护发布的 [`@zhizhuodemao/patchright`](https://www.npmjs.com/package/@zhizhuodemao/patchright)，在协议层消除已知共享自动化特征，不依赖页面级 JS 注入；强反爬站点可按需启用 `--cloak`（[CloakBrowser](https://github.com/CloakHQ/CloakBrowser) 源码层指纹 patch）。公开文档仅声明设计边界，不承诺绝对不可检测。

## 系统要求

- [Node.js](https://nodejs.org/) `^20.19.0 || ^22.12.0 || >=23`，与 `package.json` 一致。本地开发建议使用 Node 22.x（至少 22.12.0）。
- [Chrome](https://www.google.com/chrome/) 稳定版

## 快速开始（npx）

无需安装，直接在 MCP 客户端配置中添加：

```json
{
  "mcpServers": {
    "js-reverse": {
      "command": "npx",
      "args": ["js-reverse-mcp"]
    }
  }
}
```

### Claude Code

```bash
claude mcp add js-reverse npx js-reverse-mcp
```

如果你还没有可用的模型 API，或者需要配置自定义 API 地址，可以参考：[Claude Code / Codex 第三方模型 API 配置教程](docs/model-api-setup.md)。

### Codex

```bash
codex mcp add js-reverse -- npx js-reverse-mcp
```

如果你还没有可用的模型 API，或者需要配置自定义 API 地址，可以参考：[Claude Code / Codex 第三方模型 API 配置教程](docs/model-api-setup.md)。

### Cursor

进入 `Cursor Settings` -> `MCP` -> `New MCP Server`，使用上面的配置。

### VS Code Copilot

```bash
code --add-mcp '{"name":"js-reverse","command":"npx","args":["js-reverse-mcp"]}'
```

## 本地安装（可选）

```bash
git clone https://github.com/zhizhuodemao/js-reverse-mcp.git
cd js-reverse-mcp
npm ci
npm run build
```

然后在 MCP 配置中使用本地路径：

```json
{
  "mcpServers": {
    "js-reverse": {
      "command": "node",
      "args": ["/你的路径/js-reverse-mcp/build/src/index.js"]
    }
  }
}
```

上面的 `node` 命令直接运行当前仓库的编译产物。修改源码后，执行 `npm run build` 并在客户端重启 MCP 服务。`npx js-reverse-mcp` 可能解析到另一份安装，核对版本时请同时确认启动命令和入口路径。

## 反检测机制（支撑能力）

包装层本身**默认零 JS 注入**，反检测由两层正交承担（详见 [docs/anti-detection-work.md](docs/anti-detection-work.md) 与 [docs/cloak.md](docs/cloak.md)）：

| 层                             | 默认模式                                                                                                                                              | `--cloak` 模式                                                                                                                    |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **协议层**（CDP）              | 专用 Patchright fork：不调 `Runtime.enable` / `Console.enable`，在 isolated world 里执行 evaluate，移除自动化 launch flag，并持续修复已知共享实现特征 | 同                                                                                                                                |
| **源码层**（C++ 二进制 patch） | 无 —— 直接用系统 Google Chrome                                                                                                                        | CloakBrowser 二进制（按平台提供源码层指纹 patch，覆盖 `navigator.webdriver`、canvas、WebGL、audio、GPU、字体、屏幕、WebRTC、TLS） |
| **Profile 目录**               | `~/.cache/chrome-devtools-mcp/chrome-profile`（持久化登录态）                                                                                         | `~/.cache/chrome-devtools-mcp/cloak-profile`（与默认物理隔离）                                                                    |
| **实际浏览器**                 | 你装的 Google Chrome（带 Web Store、扩展、sync）                                                                                                      | 定制 Chromium 编译版（无 Google 服务、无 Web Store）                                                                              |

另外几个导航级措施（两种模式都生效）：

- **调试器生命周期** —— 导航、选择帧和普通求值不会首次启用调试器。调试器启用后，切换文档或调试目标可能触发重新附着。
- **显式 Referer** —— `new_page` / `navigate_page` 不再隐式伪造 Referer，需要时可通过可选 `referer` 参数显式指定
- **真实视口** —— 关掉 Playwright 默认的 1280×720 假视口，浏览器展示真实屏幕尺寸

**何时开 `--cloak`**：只在以上还不够、被站点指纹拦截时才用。详见 [docs/cloak.md](docs/cloak.md)。

## 工具列表（39 个）

### 页面与导航

| 工具              | 描述                                                    |
| ----------------- | ------------------------------------------------------- |
| `list_pages`      | 列出打开的页面及其快照索引（只读）                      |
| `select_page`     | 按快照索引选择标签页并回到主帧。同页主帧重选保留暂停态  |
| `new_page`        | 打开 URL 或复用 `about:blank`，返回包含所选标签页的分页 |
| `navigate_page`   | 导航、前进、后退或刷新，遇断点可提前返回 `paused: true` |
| `list_frames`     | 列出当前页面所有 frame/iframe 及其索引（只读）          |
| `select_frame`    | 按索引选择当前页面中的执行 frame                        |
| `click_element`   | 严格匹配并派发真实 CDP 点击到单个可见元素               |
| `fill_element`    | 严格匹配并向单个可见可编辑元素派发真实 CDP 输入         |
| `press_key`       | 向当前焦点或单个可见元素派发真实 CDP 按键               |
| `take_screenshot` | 截取视口或整页截图（内联返回或落盘）                    |

### 脚本分析

| 工具                 | 描述                                                       |
| -------------------- | ---------------------------------------------------------- |
| `list_scripts`       | 列出当前调试上下文加载的所有 JavaScript 脚本（只读）       |
| `get_script_source`  | 按行范围或原始 UTF-16 偏移读取 JS，WASM 仅返回长度信息     |
| `save_script_source` | 保存完整脚本或 WASM 二进制到本地文件                       |
| `search_in_sources`  | 按字面量或正则检索，返回命中行、首个命中位置和搜索覆盖情况 |

### 断点、预注入与执行控制

| 工具                      | 描述                                                               |
| ------------------------- | ------------------------------------------------------------------ |
| `set_breakpoint`          | 按 URL、`scriptId` 坐标或文本设断点，`restorable` 表示能否尝试恢复 |
| `break_on_xhr`            | 按 URL 子串设置 XHR/Fetch 断点                                     |
| `break_on_event`          | 按事件名（如 `click`、`submit`、`message`）设置事件监听断点        |
| `break_on_dom`            | 在单个 DOM 节点上设置子树/属性/移除变更断点                        |
| `set_pause_on_exceptions` | 设置异常暂停模式（`none` / `uncaught` / `all`）                    |
| `remove_breakpoint`       | 按显式 action 移除单个代码/XHR/事件/DOM 断点或全部断点             |
| `list_breakpoints`        | 列出所有活动代码/XHR/事件/DOM 断点与异常暂停状态（只读）           |
| `add_init_script`         | 注册当前页文档加载前主世界预注入脚本（后续导航/刷新生效）          |
| `list_init_scripts`       | 列出当前页已注册的预注入脚本（只读）                               |
| `remove_init_script`      | 按 ID 或 `all=true` 移除当前页预注入脚本，已执行的效果保留         |
| `get_paused_info`         | 查询当前暂停态（未暂停返回 `paused: false`）、调用栈与作用域       |
| `pause_or_resume`         | 用显式 action 暂停或恢复执行                                       |
| `step`                    | 单步调试（`over`/`into`/`out`），返回位置、参数与源码片段          |

### 网络与 WebSocket

| 工具                         | 描述                                                                   |
| ---------------------------- | ---------------------------------------------------------------------- |
| `list_network_requests`      | 按大写 `methods` 等过滤请求，或按 `cookieName` 追踪响应的 `Set-Cookie` |
| `get_network_request`        | 按 `reqid` 读取请求详情，头和正文预览按 UTF-8 字节限制                 |
| `save_network_request`       | 按 `reqid` 导出完整无截断的 headers/body/query 到本地文件              |
| `clear_network_requests`     | 清空当前页内存中的请求队列、body cache 与 initiator 映射               |
| `set_blocked_urls`           | 按通配模式列表屏蔽当前页后续网络请求（传 `[]` 清空）                   |
| `get_request_initiator`      | 读取已采集的请求发起栈，采集启动前的请求可能没有记录                   |
| `list_websocket_connections` | 列出当前页连接及握手状态，按需启动采集，无法回溯                       |
| `get_websocket_messages`     | 按 `wsid` 读取 WebSocket 帧列表、单帧详情或载荷模式聚类（只读）        |

### 浏览器状态

| 工具              | 描述                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------- |
| `list_cookies`    | 读取当前页 HTTP(S) frames 生效的完整 Cookie，含 `HttpOnly`/`Secure`/`SameSite`（只读） |
| `clear_site_data` | 清理匹配页面及帧 URL 的 Cookie、相关来源存储和帧会话存储，可选清全局 HTTP 缓存         |
| `emulate_device`  | 设置设备参数、语言和时区。先校验时区，`reset=true` 清除覆盖                            |

### 运行时求值

| 工具              | 描述                                                                       |
| ----------------- | -------------------------------------------------------------------------- |
| `evaluate_script` | 在运行态（隔离/主世界）或暂停调用帧执行 JavaScript，支持落盘与本地输入文件 |

## 配置选项

所有选项均可省略。`--browserUrl` 连接已有浏览器，与 `--cloak` 互斥。`--isolated` 只对本服务启动的浏览器生效。涉及本地文件时，可用 `--allowedRoots` 限定读写目录。

| 选项               | 描述                                                                                                                                                                                                                      | 默认值  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `--cloak`          | 切换到 CloakBrowser 隐身二进制（取代系统 Chrome）。启用按平台提供的 C++ 源码层指纹 patch。首次启动自动下载 ~200MB 二进制；指纹身份按 profile 持久化。详见 [docs/cloak.md](docs/cloak.md)。                                | `false` |
| `--isolated`       | 使用临时 user-data-dir（cookies/localStorage 不保留，关闭时自动清理）                                                                                                                                                     | `false` |
| `--browserUrl, -u` | 连接到已运行的 Chrome 实例（CDP HTTP 端点，如 `http://127.0.0.1:9222`）。MCP 会自动探测出 WebSocket debugger URL。本地 Chrome、AdsPower、BitBrowser 等怎么拿到这个端点详见 [docs/cdp-endpoint.md](docs/cdp-endpoint.md)。 | –       |
| `--logFile`        | 写入 `0600` 普通文件的 MCP 调试日志；详细日志仅使用 `DEBUG=mcp:*`。不要使用 `DEBUG=*`，浏览器协议日志可能泄露页面、Cookie、脚本和凭据。                                                                                   | –       |
| `--allowedRoots`   | 可重复指定 Agent 允许读写的本地目录；解析真实路径并拒绝符号链接越界。启用时禁用 `file:`、`view-source:file:` 和 `filesystem:file:` 浏览器页面。未指定时本地文件访问不受目录限制，启动时会打印安全警告。                   | –       |

### 示例配置

**默认 —— 系统 Chrome + 持久化登录态**（绝大多数调试场景推荐）：

```json
{
  "mcpServers": {
    "js-reverse": {
      "command": "npx",
      "args": ["js-reverse-mcp"]
    }
  }
}
```

**`--cloak` —— 强反爬站点**（Cloudflare Turnstile / DataDome / FingerprintJS 防护）：

> **强烈推荐：先把二进制预下载好**（一次性，~30–60 秒）。**不做这一步**的话，首次启动带 `--cloak` 的 MCP 会**静默下载 ~200MB**，看起来像 MCP 卡住了：
>
> ```bash
> npx cloakbrowser install
> ```
>
> （`cloakbrowser` 包已经通过 `optionalDependencies` 一起装好，这条命令只是触发它自带的二进制下载逻辑，有进度条）

```json
{
  "mcpServers": {
    "js-reverse-cloak": {
      "command": "npx",
      "args": ["js-reverse-mcp", "--cloak"]
    }
  }
}
```

**两套并行** —— 两个 MCP 实例 profile 物理隔离，根据目标站点切换：

```json
{
  "mcpServers": {
    "js-reverse": {
      "command": "npx",
      "args": ["js-reverse-mcp"]
    },
    "js-reverse-cloak": {
      "command": "npx",
      "args": ["js-reverse-mcp", "--cloak"]
    }
  }
}
```

**`--isolated` —— 每次全新 profile**（不保留 cookies/localStorage）：

```json
{
  "mcpServers": {
    "js-reverse": {
      "command": "npx",
      "args": ["js-reverse-mcp", "--isolated"]
    }
  }
}
```

### 连接到已运行的 Chrome / 第三方指纹浏览器

`--browserUrl` 只接受 **CDP endpoint**（能响应 `/json/version` 的 HTTP 端点），不接受厂商私有 Local API。本地 Chrome、AdsPower、BitBrowser 等场景下怎么拿到 CDP 端口，详见专门的文档：

📖 **[docs/cdp-endpoint.md —— 如何拿到 CDP 调试端口](docs/cdp-endpoint.md)**

最短路径（本地 Chrome）：

```bash
# 先关掉所有 Chrome 窗口，然后
/Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome \
  --remote-debugging-port=9222 --user-data-dir=/tmp/chrome-debug
```

```json
{
  "mcpServers": {
    "js-reverse": {
      "command": "npx",
      "args": ["js-reverse-mcp", "--browserUrl", "http://127.0.0.1:9222"]
    }
  }
}
```

指纹浏览器（AdsPower、BitBrowser 等）的 CDP 端口是**每次启动随机变化**的，必须通过厂商 Local API 启动浏览器后再提取，操作步骤和示例脚本都在上面那篇文档里。

## 故障排除

### 被反爬系统拦截

如果访问某些站点被拦截（如知乎返回 40362、Cloudflare 挑战死循环）：

1. **先试 `--isolated`** —— 用全新 profile 排除残留状态污染：
   ```json
   "args": ["js-reverse-mcp", "--isolated"]
   ```
2. **还不行就开 `--cloak`** —— 启用按平台提供的源码层指纹 patch：
   ```json
   "args": ["js-reverse-mcp", "--cloak"]
   ```
3. **最后再考虑手动清持久化 profile**（会丢登录态）：
   ```bash
   rm -rf ~/.cache/chrome-devtools-mcp/chrome-profile
   ```

什么时候该开 `--cloak`、什么时候不该开，详见 [docs/cloak.md](docs/cloak.md)。

## Agent 路由评测（维护者）

`npm run eval:routing:validate` 会离线校验实际 MCP `tools/list`、server instructions 与 `evals/tool-routing.json` 的 42 条工具选择契约；该命令不会访问模型端点，并已纳入 presubmit。

真实模型评测是显式 opt-in，会逐条调用 OpenAI-compatible Chat Completions 端点并可能产生费用：

```bash
MCP_ROUTING_EVAL_ENDPOINT=https://api.example.com/v1/chat/completions \
MCP_ROUTING_EVAL_MODEL=model-name \
MCP_ROUTING_EVAL_API_KEY=secret \
npm run eval:routing
```

`MCP_ROUTING_EVAL_API_KEY` 对无需认证的本地端点可省略；带凭据的远程端点必须使用 HTTPS，HTTP 仅允许 loopback。可用 `MCP_ROUTING_EVAL_TIMEOUT_MS` 调整单条请求超时。默认要求 100% 通过，跨模型对比时可用 `MCP_ROUTING_EVAL_MIN_PASS_RATE` 设置 `(0, 1]` 阈值。评测不会输出 API key、endpoint 或端点错误响应正文。

## 安全提示

此工具会将浏览器内容暴露给 MCP 客户端，允许检查、调试和修改浏览器中的任何数据。请勿在包含敏感信息的页面上使用。

`evaluate_script.localFilePath`、各类 `outputFile`/`filePath` 会让 MCP 进程读取或写入宿主机文件。生产或共享环境应使用一个或多个 `--allowedRoots` 收窄到专用工作目录；未配置时访问范围不受限制。启用 `--allowedRoots` 后，`file:`、`view-source:file:` 和 `filesystem:file:` 浏览器页面也会被拒绝，避免通过浏览器导航绕过目录边界；需要调试本地页面时，只能在明确接受本地文件暴露风险的会话中不配置该选项。

## 许可证

Apache-2.0
