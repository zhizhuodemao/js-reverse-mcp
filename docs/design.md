# 设计理念与系统架构

[English](design.en.md) | 中文

本文档记录 `js-reverse-mcp` 的核心设计原则、工具拆分标准与运行时边界，作为后续修复 Bug、增删工具和重构模块的共同依据。

## 1. 实现目标

目标不是把 Chrome DevTools API 原样搬给模型，也不是做一个无头爬虫框架，而是为 AI Agent 提供一套**正交、可验证、诚实表达边界**的浏览器逆向原语：覆盖页面导航、DOM 交互、网络与 WebSocket 捕获、Cookie 与站点状态、源码检索、断点与预注入脚本、运行时求值以及本地文件读写。

## 2. 最高设计原则（AI-Native）

> **每一个工具、每一个参数、每一个返回字段，都必须能够解释它帮 AI 作出了什么判断、避免了什么错误，或减少了哪一次不必要的调用。**

由此推导出四条硬规则：

1. **只声明边界，不教 AI 怎么做（机制与策略分离）**
   - 工具层提供原语与硬契约（Mechanism），逆向工作流与经验套路属于 Skill / Prompt 层（Policy）。
   - 工具描述与运行时输出不塞 `Tip:` / `Next step:` / SOP 教程；只陈述不可从常识推导的私有事实与约束（非回溯、FIFO 淘汰、失效条件、截断阈值、能力盲区、副作用范围）。
2. **方法的本质是约束（零静默忽略）**
   - 互斥参数或在当前状态下无效的参数（如未暂停时传 `frameIndex`、暂停时传 `mainWorld`、`format="png"` 传 `quality`、`type="reload"` 传 `url`）必须显式抛出 `INVALID_ARGUMENT` / `PRECONDITION_FAILED`，绝不静默忽略。
   - **区分真边界与伪约束**：移除由 AI 自签的 `confirm=true` 参数（宿主审批通过 MCP `annotations` 的 `readOnlyHint` / `destructiveHint` / `openWorldHint` 声明）；保留写文件时的 `confirmOverwrite`（磁盘是否已存在文件是外部未知状态，默认拒绝覆写可真实防止误毁证据）。
3. **尽可能正交（可重读快照拆读写，瞬时执行不拆）**
   - 对内存中的静态快照（页面列表、Frame 列表、网络请求、WebSocket、脚本源码），按「列表选择 / 单条详情 / 落盘导出」拆分，让所有高频读取保持纯净的 `readOnlyHint: true` 并消除模式参数乱炖。
   - 对非幂等的瞬时操作（`evaluate_script`、`take_screenshot`），落盘参数保留在原工具上，避免二次执行改变现场状态。
4. **诚实证据与单一真相源**
   - 文本输出与 `structuredContent.data` 由同一份类型化领域结果渲染，不静默丢字段，也不出现双口径矛盾。
   - 未暂停时 `get_paused_info` 返回 `{paused: false}` 而非抛错；在途 pending 请求明确区分「等待响应」与「断点暂停」；所有工具显式声明 `outputSchema`。

## 3. 系统分层架构

```text
MCP Client
  │
  ▼
src/main.ts                 CLI 参数解析、Server 装配、优雅退出
  │
  ▼
src/executeTool.ts          唯一执行管线：全局 Mutex → URL 守卫 → 按需能力初始化 → Handler → 错误归一化
  │
  ├── src/tools/registry.ts 显式工具清单（34 个正交工具）
  ├── src/tools/*.ts        输入契约校验、编排与输出装配
  ├── src/domains/*         纯领域查询、编解码、流量分析与纯渲染（不依赖 MCP 传输层）
  └── src/McpResponse.ts    纯响应信封（text / image / structuredContent）
  │
  ▼
src/McpContext.ts           会话门面：页面/Frame、懒加载 CDP 能力、Collector、Debugger、InitScripts、文件访问
  ├── PageCollector / WebSocketCollector / DebuggerContext
  └── CdpSessionProvider / ToolCallRunner / ToolError / LocalFileAccess
```

## 4. 核心运行时边界

| 维度                 | 硬边界                                                                                                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **作用域**           | 网络、WebSocket、Cookie、预注入脚本按**当前页**隔离；Frame、点击、求值、脚本与断点按**当前 Frame / 调试上下文**生效。                                                     |
| **懒加载与隐身**     | 导航、Frame 列表/切换、Cookie 查询与常规 `evaluate_script` 均**不触发 `Debugger.enable`**；CDP 域仅在工具显式声明 `capabilities` 时按需激活。                             |
| **非回溯采集**       | HTTP、Initiator 与 WebSocket 采集均不回溯；HTTP 请求保留在 5000 条 FIFO 队列中，`reqid` 单调递增永不复用。                                                                |
| **短暂 ID 生命周期** | `scriptId` 在导航或调试目标切换后失效；`callFrameId` / `frameIndex` 在 `step` 或 `resume` 后失效；`pageIdx` / `frameIdx` 随页面或 Frame 变动偏移。                        |
| **坐标系与上限**     | 全站统一 **1-based 行号、0-based 列号**；内联网络头/体限 4096B、脚本源码限 4000 字符、求值 JSON 限 8192 字符、WebSocket 载荷限 10000 字符、内联截图限 2MB。               |
| **可见性与文件安全** | `document.cookie` 看不到 `HttpOnly` Cookie（由 `list_cookies` 与 `list_network_requests(cookieName)` 补齐）；本地文件读写统一受 `--allowedRoots` 约束并拒绝符号链接越界。 |

## 延伸阅读

- 全量工具契约（自动生成）：[tool-reference.md](tool-reference.md)
- 反检测分层边界：[anti-detection-work.md](anti-detection-work.md)
- `--cloak` 使用指南：[cloak.md](cloak.md)
- `--browserUrl` 连接 CDP 端点：[cdp-endpoint.md](cdp-endpoint.md)
