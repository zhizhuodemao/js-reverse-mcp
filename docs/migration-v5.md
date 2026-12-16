# js-reverse-mcp 5.0.0

## 从 4.x 升级

**最低版本为 Node.js 22.12.0。** 5.0.0 提供 39 个工具。升级后重启 MCP 服务，让客户端重新获取 `tools/list`。如果客户端固定了版本号，请将启动参数改为 `js-reverse-mcp@5.0.0`。更新保存的提示词和工具调用模板，移除未声明的参数。

暂停和单步现在按同一规则显示脚本位置。`get_paused_info` 的 `callFrames[].url` 与 `step` 的 `callFrame.url` 优先使用脚本 URL，其次使用调用帧 URL。两者都缺失时显示 `script:<id>`，读取源码请传 `location.scriptId`。行号从 1 开始，列号和脚本内偏移从 0 开始。

## Upgrading from 4.x

**Node.js 22.12.0 or later is required.** Version 5 exposes 39 tools. If you pin the package, update your launch arguments to `js-reverse-mcp@5.0.0`. Restart the MCP server and refresh `tools/list`. Remove undeclared arguments from saved calls and prompts. Strict validation now rejects them.

Both `get_paused_info` and `step` resolve frame URLs from script metadata first, then the frame. When both are empty, `script:<id>` identifies the script. Use `location.scriptId` to read the source. Lines start at 1. Columns and script offsets start at 0.

## 调用迁移对照 / Tool migration

| 4.x                                                      | 5.0.0                                                     |
| -------------------------------------------------------- | --------------------------------------------------------- |
| `list_console_messages`                                  | 已移除，无直接替代 / Removed without a direct replacement |
| `set_breakpoint_on_text`                                 | `set_breakpoint` with `text`                              |
| `select_page()` / `select_frame()`                       | `list_pages()` / `list_frames()`                          |
| `select_page(listPageIdx)` / `select_frame(listPageIdx)` | `list_pages(pageIdx)` / `list_frames(pageIdx)`            |
| `list_network_requests(reqid)`                           | `get_network_request(reqid)`                              |
| `list_network_requests(reqid, outputFile, outputPart)`   | `save_network_request(reqid, filePath, part)`             |
| `get_request_initiator(requestId)`                       | `get_request_initiator(reqid)`                            |
| `get_websocket_messages()`                               | `list_websocket_connections()`                            |
| `get_websocket_messages(wsid, show_content)`             | `get_websocket_messages(wsid, includePayload)`            |

用 `select_page({pageIdx})` 或 `select_frame({frameIdx})` 切换目标。`list_pages` 和 `list_frames` 的分页参数只翻页。以下工具不再接受 `confirm`。写入已有文件仍需 `confirmOverwrite: true`。

Use `select_page({pageIdx})` or `select_frame({frameIdx})` to switch targets. Pagination on list tools leaves the target unchanged. Remove `confirm` from the following tools. Overwriting an existing file still requires `confirmOverwrite: true`.

- `clear_network_requests`
- `clear_site_data`
- `click_element`
- `evaluate_script`
- `remove_breakpoint`
