# 反检测分层边界

[English](anti-detection-work.en.md) | 中文

`js-reverse-mcp` 的反检测按两层正交分工：**协议层**（专用 Patchright fork）+ 可选**源码层**（CloakBrowser 二进制）。MCP 包装层本身**默认零 JS 注入、零 `Object.defineProperty` stealth hack**，只负责按需激活 CDP 与隔离 profile。

## 1. 分层架构

```text
站点 JS 可见表面
├── 协议层：@zhizhuodemao/patchright（默认与 --cloak 均启用）
│   • 跳过 Runtime.enable / Console.enable 等典型 CDP 泄露点
│   • evaluate 默认运行在隔离世界（isolated world）
│   • 净化自动化启动参数（移除 --enable-automation 等）
└── 源码层：CloakBrowser 二进制（仅 --cloak 启用）
    • 按平台提供 C++ 源码级 patch（navigator.webdriver / canvas / WebGL / audio / GPU / TLS）
    • 指纹由持久化 seed 派生，按 profile 保持一致
```

## 2. 包装层边界措施

1. **按能力懒激活 CDP**：导航（`new_page` / `navigate_page`）、页面/Frame 管理（`list_pages` / `select_page` / `list_frames` / `select_frame`）、Cookie 查看（`list_cookies`）及非调试态 `evaluate_script` 均**不触发 `Debugger.enable`**。CDP 域仅在工具显式声明 `capabilities` 时由 `src/executeTool.ts` 触发初始化。
2. **默认零隐式 JS 注入**：MCP 自身不注入任何 stealth patch。`add_init_script` 仅在分析师显式调用时，按页通过 `Page.addScriptToEvaluateOnNewDocument` 注册用户自己的逆向 Hook，不用于隐蔽伪造浏览器属性。
3. **显式 Referer**：`new_page` 与 `navigate_page` 不再隐式伪造 Referer；需要特定入站来源时由调用方显式传入 `referer`。
4. **真实视口与有头模式**：禁用 Playwright 默认 1280×720 假视口（`viewport: null`），固定有头模式（`headless: false`），并附带 `--test-type` 抑制 Chrome 顶部 dev-flag 提示条（UX 标记，非 stealth）。
5. **物理隔离 Profile 目录**：系统 Chrome 使用 `~/.cache/chrome-devtools-mcp/chrome-profile`，`--cloak` 使用 `~/.cache/chrome-devtools-mcp/cloak-profile`，避免不同 Chromium 版本缓存互相破坏。

## 3. 维护红线

- **不要在包装层添加 JS 级 stealth patch**：通过 `Object.defineProperty` 改写 `navigator.*` / `screen.*` / `chrome.*` 会留下 descriptor、`Error.stack` 与 `.toString()` 痕迹，反而触发高强度风控。
- **不要堆砌 config 级伪装启动参数**：如硬编码 `--lang`、`--window-size`、`--fingerprinting-*` 等组合本身会成为异常指纹且随 Chrome 版本失效。
- **不要在非调试工具上声明 `capabilities: ['debugger']`**：保持 `Debugger.enable` 严格按需触发。

## 4. 已知残留特征

以下特征在 Patchright 等协议层方案中同样存在，不应尝试用 JS patch 掩盖：

| 特征                                 | 当前表现         | 说明                         |
| ------------------------------------ | ---------------- | ---------------------------- |
| `chrome.runtime` / `chrome.app`      | `undefined`      | Chrome 在 CDP 受控态自动隐藏 |
| `evaluate_script` 栈中的隔离世界标记 | 仅求值调用栈可见 | Patchright 隔离世界机制所致  |

## 延伸阅读

- `--cloak` 配置与排障：[cloak.md](cloak.md)
- 设计理念与系统架构：[design.md](design.md)
- CloakBrowser：https://github.com/CloakHQ/CloakBrowser
- Patchright：https://github.com/Kaliiiiiiiiii-Vinyzu/patchright-nodejs
