# 设计原则与运行时边界

[English](design.en.md) | 中文 · [工具参考](tool-reference.md)

**一条结果应当让下一次调用能选对目标、知道证据覆盖到哪里，并能判断重试的代价。** 这也是增加工具、参数或返回字段时的评审标准。本文说明跨工具的行为，逐个工具的参数和返回字段由 `tools/list` 生成。

工具层说明可观察的事实和约束，工作流由调用方选择。可重复读取的记录按列表、详情和导出分工。求值和截图直接接受文件参数，避免为了保存结果而再次执行。互斥参数和无效状态应在执行前显式拒绝。

## 1. 结果怎么读

成功调用的 `structuredContent` 包含 `ok`、`tool`、`summary` 和 `data`。`summary` 供快速浏览，缺少专门摘要时取首行非空文本。后续调用使用 `data` 中的标识和坐标。文本可能有行号、缩进、省略号或脱敏标记。

| 看到的结果                                                      | 能作出的判断                                                         |
| --------------------------------------------------------------- | -------------------------------------------------------------------- |
| `get_paused_info` 返回 `paused: false`                          | 当前没有暂停。调用成功，调用栈为空。                                 |
| `search_in_sources` 返回 `searchedScripts: 0, failedScripts: 0` | 本次没有候选脚本。动态脚本的解析事件可能还未到达，服务没有隐式等待。 |
| `failedScripts > 0` 且仍有成功搜索的脚本                        | 结果只覆盖成功部分。所有候选都失败时返回 `CDP_ERROR`。               |
| `list_websocket_connections` 返回 `captureJustStarted: true`    | 此次调用刚启动采集，空列表无法排除之前已有连接。                     |
| `get_network_request` 返回 `request.pending: true`              | 响应尚不可用。`request.debuggerPaused` 标明当前调试器是否暂停。      |
| `clear_site_data` 成功且 `warnings` 非空                        | 清理可能只完成了一部分。核对各项成功和失败记录。                     |

运行时错误通过 `isError: true` 和 `structuredContent.error` 返回，后者含 `code`、`message`、`retryable`。输入不符合 MCP Schema 时，客户端可能直接收到 JSON-RPC 错误。`readOnlyHint` 等注解供宿主判断权限，读取操作也可能启动采集或附着调试器。

## 2. 目标与标识的有效期

| 标识                                 | 作用域与失效条件                                                                                                      |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `pageIdx`、`frameIdx`                | 从 0 开始的快照索引。页面或帧增删后可能移动。`select_page.pageIdx` 指标签页，`list_pages.pageIdx` 指结果分页。        |
| `reqid`、`wsid`、初始化脚本 `id`     | 三类标识各自跨页递增，只在所属页面查找。初始化脚本 ID 为字符串，内部另存 Chrome 的会话标识。重启服务后不能沿用旧 ID。 |
| `scriptId`                           | 属于当前调试目标。更换文档或重建调试会话后重新获取。仅更改 URL 片段或调用 `pushState` 可能仍是同一文档。              |
| `callFrameId`、暂停时的 `frameIndex` | 仅对当前暂停有效。单步或恢复后重新获取。`frameIndex: 0` 是栈顶，`frameIdx: 0` 是页面主帧。                            |
| WebSocket 的 `frameIndex`            | 连接内稳定递增，淘汰旧帧后不重排。与暂停栈索引无关。                                                                  |

`get_paused_info` 和 `step` 的调用帧 URL 优先取脚本 URL，其次取 CDP 帧 URL。如果两者都为空，`script:<id>` 仅标识脚本。读取源码时传 `location.scriptId`。

`list_pages` 默认返回第一页，每页 20 项。`new_page`、`select_page`、`navigate_page` 的快照包含所选标签页。重选当前页会回到主帧，已在主帧时保留暂停和临时断点。子帧自行分离后，`list_pages` 和 `list_frames` 可返回 `frameSelectionInvalidated: true`。依赖该帧的调用会报 `CONFLICT`，可用 `select_frame` 重新选择。

`navigate_page` 等待 `DOMContentLoaded`。若先命中断点，返回 `navigationStatus: "paused"` 和 `paused: true`，文档可能尚未加载完。导航、选帧和运行态求值不会首次启动调试器。已启用的调试器可能随文档或目标变化重新附着。同源帧可能共享调试会话，因此脚本列表的范围可能比所选帧更广。

## 3. 从命中位置到原文和断点

例如，某条 `matches[]` 记录带有 `scriptId: "42"`、`lineNumber: 9`、`columnNumber: 2`、`offset: 118`。以下两次调用使用同一条记录的不同字段。

| 工具                | 示例参数                                            |
| ------------------- | --------------------------------------------------- |
| `get_script_source` | `{"scriptId":"42","offset":118,"length":160}`       |
| `set_breakpoint`    | `{"scriptId":"42","lineNumber":9,"columnNumber":2}` |

- **位置单位**。行从 1 开始，列和 `offset` 从 0 开始。列和偏移按 UTF-16 码元计数。`offset` 始终相对原始脚本。普通内联脚本行列按 HTML 文档定位，首行叠加起始列。带 `//# sourceURL` 的脚本从自身第 1 行、第 0 列开始。
- **搜索**。CDP 的搜索行按 LF 切分。服务将返回的命中行按 LF、CRLF、CR、U+2028、U+2029 展开，再按行应用 `excludeMinified` 和结果上限。`totalMatches` 统计过滤后的匹配行，同一行只返回第一个命中位置。原文不可用时 `offset` 可能缺失。默认最多展示 30 行。
- **读取**。首尾行均包含在范围内。`data.source` 保留行间的原始分隔符。整段和按行读取超过 4000 个码元时给出预览及 `truncated`。偏移模式单独使用 `offset`、`length`，默认长度 1000，`endOffset` 不包含在切片内。URL 查找先精确匹配再按子串查找，多个候选取最近解析的脚本。未命中返回 `NOT_FOUND`。保存原始 JS 时使用 `format: false`，默认格式化可能改变坐标。WASM 内联只给出长度信息。
- **断点**。`set_breakpoint(text)` 区分大小写，`occurrence` 从 1 开始计数，同一行可有多次命中。任一候选搜索失败会拒绝设置。仅有一个同 URL 脚本且没有 `sourceURL` 标记时，文本定位可创建 URL 断点。同名、动态命名或无 URL 脚本按 `scriptId` 绑定，返回 `restorable: false`。
- **恢复**。切换调试会话时，服务尝试移除旧会话的 XHR、事件和 DOM 断点。URL、XHR、事件断点与异常暂停设置会尽力恢复。DOM 断点绑定具体节点。`restorable: true` 表示可以尝试恢复，实际状态见 `list_breakpoints`。

## 4. 网络与站点状态

HTTP、请求发起栈和 WebSocket 都无法补录启用前的事件，开始记录的时间各不相同。

| 数据       | 开始时间与保留范围                                                                                                                                                                               |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| HTTP 请求  | 页面挂接时注册监听。每页 FIFO 保留 5000 条，跨导航保留。响应体缓存每条最多 5 MiB，每页共 50 MiB。请求记录仍在时，正文也可能已不可读。                                                            |
| 请求发起栈 | 首次请求 `network` 能力时开始采集。已有 `reqid` 也可能没有对应调用栈。`clear_network_requests` 清除当前页的请求、正文缓存和发起栈映射。                                                          |
| WebSocket  | 首次使用 WebSocket 工具时启动。默认列当前文档，`includePreservedConnections` 可纳入历史，合计最多三个文档窗口，每个最多 500 个连接。每页最多保留 10,000 帧和 16 MiB 载荷，先达到的上限触发淘汰。 |

- WebSocket 创建后为 `connecting`。握手返回 101 或出现收发文本帧、二进制帧后才标为 `open`。迟到事件不会重新打开 `closed` 连接。URL 过滤实际排除了连接时才返回 `totalUnfiltered`。单帧预览上限为 10,000 个码元，二进制使用 Base64。
- `list_network_requests.methods` 接受大写枚举。`get_network_request` 的 `data.request` 含状态、计时、请求头和可用的响应、正文及导出提示。头部各区块及各正文预览分别按 4096 个 UTF-8 字节限制，计入截断标记。HTTP 和 WebSocket 的 JSON 文本保留大整数、重复键和转义。提取完整数据用 `save_network_request`，导出内容可能含未脱敏值。
- `list_cookies` 查询匹配当前页及 HTTP(S) 子帧 URL 的浏览器 Cookie，包含 `HttpOnly`。`list_network_requests(cookieName)` 追踪响应的 `Set-Cookie`。同一浏览器上下文中的其他标签页可能共享这些 Cookie 和来源存储。
- `clear_site_data` 需要未暂停的 HTTP(S) 页面。按名称、域和路径清理匹配的 Cookie，同组分区 Cookie 可能一并清除。另按来源清除非 Cookie 存储，按帧清除 `sessionStorage`。仅 `clearBrowserCache: true` 会清理浏览器全局 HTTP 缓存。
- `emulate_device` 在应用覆盖前校验 `timezoneId`。非法时区返回 `INVALID_ARGUMENT` 并保留现有设置。`reset: true` 和覆盖参数互斥。

## 5. 求值、写盘与超时

`evaluate_script` 运行时默认在所选帧的隔离世界执行，`mainWorld: true` 使用页面主世界。暂停时通过 `frameIndex` 选择调用栈中的帧，默认使用栈顶，传入 `mainWorld` 会报错。已完成的 Promise 可读取日期和稀疏数组，其中空槽按 JSON 规则显示为 `null`。仍在等待的 Promise 无法继续，暂停态异步二进制结果也受限。`get_paused_info` 每个非全局作用域最多展示 20 个变量，值预览最多 200 个码元，保留双下划线变量和 `null`。`scopes[].variables[].value` 是显示文本，`omittedCount` 记录该作用域省略的变量数。

| 时点       | 行为                                                                                                                                                                                                                             |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 执行前     | `outputFile` 先检查路径和覆盖权限。已有文件默认要求 `confirmOverwrite: true`。`localFilePath` 只接收单个绝对路径，运行时最多 10 MiB，暂停时最多 512 KiB。                                                                        |
| 执行后     | 内联 JSON 超过 8192 个码元会截断。`ArrayBuffer` 或视图可保存为原始字节，支持同源跨帧缓冲区和零长度视图。指定 `outputFile` 时，`undefined` 会报 `PRECONDITION_FAILED` 并保留旧文件。写盘竞态或 I/O 错误也可能发生在 JS 执行之后。 |
| 超时或取消 | 默认等待互斥锁的上限为 35 秒。取得上下文后，执行预算默认 35 秒，`evaluate_script` 为 30 秒。取消信号发出后，迟到的求值结果不会再发起写盘。底层操作结束后才释放锁，实际响应可晚于预算。已执行的页面代码和已启动的 I/O 无法回滚。  |

`add_init_script` 注册的代码在所选页后续文档加载时运行，移除只影响之后的加载。`take_screenshot` 未指定路径时，小于 2,000,000 字节的图像内联返回，达到上限则保存到临时文件。`--allowedRoots` 可限制调用方指定的文件路径，未配置时没有目录白名单。

## 6. 代码与文档维护

| 责任           | 实现                                                                                                                                                                                                                   |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 注册与启动     | [main.ts](../src/main.ts) 使用 [registry.ts](../src/tools/registry.ts) 注册工具，首次调用时获取浏览器上下文。                                                                                                          |
| 调用与返回     | [executeTool.ts](../src/executeTool.ts) 串行执行、检查 URL、初始化能力并验证输出。[ToolCallRunner.ts](../src/ToolCallRunner.ts) 管理取消和等待。[McpResponse.ts](../src/McpResponse.ts) 组装成功响应。                 |
| 目标与采集     | [McpContext.ts](../src/McpContext.ts) 组合 [TargetState](../src/TargetState.ts)、[DebuggerContext](../src/DebuggerContext.ts)、[HTTP 采集](../src/PageCollector.ts)和 [WebSocket 采集](../src/WebSocketCollector.ts)。 |
| 工具与领域逻辑 | [tools](../src/tools) 定义参数和调用流程。[domains](../src/domains) 实现查询、坐标换算、编解码和渲染。                                                                                                                 |

`npm run docs` 构建本地服务并从 `tools/list` 生成[工具参考](tool-reference.md)。`npm run docs:check` 校验生成内容和双语 README 的工具名与数量。说明文字和跨工具行为需对照 [Chrome 端到端测试](../tests/e2e/mcp-e2e.e2e.ts) 复核。设计变更时同步更新[英文版](design.en.md)。

[浏览器连接](cdp-endpoint.md) · [浏览器模式](cloak.md) · [能力边界](anti-detection-work.md)
