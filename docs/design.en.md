# Design principles and runtime behavior

English | [中文](design.md) · [Tool reference](tool-reference.md)

**A result should tell the next caller which target to use, what the observation covers and what a retry could change.** Use these questions to review new tools, parameters and fields. This guide covers behavior across calls. The reference lists inputs and result fields from `tools/list`.

Tools describe observable facts and constraints. Callers choose the workflow. Retained records support separate listing, inspection and export. Evaluation and screenshots accept a file destination directly so saving a result does not require repeating the action. Reject incompatible inputs and invalid states before performing the action.

## 1. Interpreting results

A successful `structuredContent` contains `ok`, `tool`, `summary` and `data`. The summary falls back to the first nonempty line of text. Use IDs and coordinates from `data` in subsequent calls. Display text can include line numbers, indentation, ellipses and redaction markers.

| Observation                                                        | Interpretation                                                                                                                         |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `get_paused_info` returns `paused: false`                          | The call succeeded. Execution is running and the stack is empty.                                                                       |
| `search_in_sources` reports `searchedScripts: 0, failedScripts: 0` | There were no candidates at lookup time. A dynamically loaded script may still be awaiting its parse event. There is no implicit wait. |
| `failedScripts > 0` with some scripts searched                     | The result covers only successful searches. If every candidate fails, the tool returns `CDP_ERROR`.                                    |
| `list_websocket_connections` returns `captureJustStarted: true`    | This call started capture. An empty list cannot rule out earlier connections.                                                          |
| `get_network_request` returns `request.pending: true`              | Response data is unavailable. `request.debuggerPaused` indicates whether execution is paused.                                          |
| `clear_site_data` succeeds with a nonempty `warnings` array        | Cleanup may be partial. Check the success and failure records.                                                                         |

Runtime failures set `isError: true` and return `structuredContent.error` with `code`, `message` and `retryable`. Input validation may fail earlier with a JSON-RPC error. The host can use annotations such as `readOnlyHint` when deciding permissions. Reads can start capture or attach the debugger.

## 2. Targets and identifier lifetimes

| Identifier                            | Scope and lifetime                                                                                                                                                                                        |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pageIdx`, `frameIdx`                 | Zero-based snapshot indices can shift when pages or frames change. `select_page.pageIdx` identifies a tab. `list_pages.pageIdx` selects a result page.                                                    |
| `reqid`, `wsid`, init script `id`     | Each kind has its own increasing sequence across tabs. Lookups use the owning tab. Init script IDs are strings mapped to Chrome's session-local identifiers. Discard old IDs after restarting the server. |
| `scriptId`                            | Scoped to a debugger target. Resolve again after a new document or a debugger session rebuild. A hash change or `pushState` can leave the document intact.                                                |
| `callFrameId` and paused `frameIndex` | Valid for one pause. Resolve again after stepping or resuming. `frameIndex: 0` means the top stack frame. `frameIdx: 0` means the main page frame.                                                        |
| WebSocket `frameIndex`                | Stable within one connection. Eviction leaves gaps. This index is independent of the paused stack.                                                                                                        |

`get_paused_info` and `step` use the script URL, then the CDP frame URL. When neither is available, `script:<id>` identifies the script. Pass `location.scriptId` to read its source.

`list_pages` defaults to the first 20 tabs. `new_page`, `select_page` and `navigate_page` return the slice containing the selected tab. Reselecting a tab returns to its main frame. If already there, the pause and temporary breakpoints survive. When a selected iframe detaches on its own, `list_pages` and `list_frames` can report `frameSelectionInvalidated: true`. Calls requiring that frame fail with `CONFLICT` until a live frame is selected.

`navigate_page` waits for `DOMContentLoaded`. A breakpoint can return `navigationStatus: "paused"` and `paused: true` before loading finishes. Navigation, frame selection and running-page evaluation do not start a fresh debugger. An active debugger can reattach after a document or target change. Same-origin frames can share a session, so the script list can extend beyond the selected frame.

## 3. From a search hit to source and breakpoints

Consider a `matches[]` entry with `scriptId: "42"`, `lineNumber: 9`, `columnNumber: 2` and `offset: 118`. The following calls use different fields from that same entry.

| Tool                | Example input                                       |
| ------------------- | --------------------------------------------------- |
| `get_script_source` | `{"scriptId":"42","offset":118,"length":160}`       |
| `set_breakpoint`    | `{"scriptId":"42","lineNumber":9,"columnNumber":2}` |

- **Coordinates**. Lines start at 1. Columns and offsets start at 0 and count UTF-16 code units. `offset` is always relative to the original script. Ordinary inline scripts use HTML document coordinates, including the starting column on the first line. Scripts with `//# sourceURL` start at their own line 1, column 0.
- **Search**. CDP search splits lines at LF. The server expands returned lines at LF, CRLF, CR, U+2028 and U+2029 before applying `excludeMinified` and the result limit. `totalMatches` counts matching lines after filtering. Each entry describes the first hit on that line. `offset` can be absent when raw source is unavailable. The default display limit is 30 lines.
- **Reading**. Line ranges include both endpoints. `data.source` preserves the original line separators between selected lines. Full and line reads above 4,000 code units return a preview and `truncated`. Offset mode uses `offset` and `length` independently, with a default length of 1,000 and an exclusive `endOffset`. URL lookup tries exact matches before substrings and takes the most recently parsed candidate. A miss returns `NOT_FOUND`. Use `format: false` to save original JS because default formatting can change coordinates. Inline WASM reads report size metadata.
- **Breakpoints**. `set_breakpoint(text)` matches case-sensitive literals. `occurrence` starts at 1 and counts multiple hits on one line. Any failed candidate search stops the operation. A unique URL without a `sourceURL` directive permits a URL breakpoint. Duplicate URLs, named dynamic scripts and scripts without a URL bind to `scriptId` with `restorable: false`.
- **Restoration**. When switching sessions, the server attempts to remove XHR, event and DOM registrations from the old session. URL, XHR and event breakpoints and exception settings are restored when possible. DOM breakpoints belong to individual nodes. `restorable: true` indicates eligibility. Inspect `list_breakpoints` for current state.

## 4. Traffic and site state

HTTP, initiator and WebSocket capture start at different times. None can reconstruct events that occurred before capture.

| Data             | Capture and retention                                                                                                                                                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP requests    | Listeners attach when the page is attached. A per-page FIFO retains 5,000 requests across navigations. Response bodies have cache limits of 5 MiB each and 50 MiB per page. A retained record can outlive its body.                                                                   |
| Initiator stacks | Capture starts when a tool first requests the `network` capability. Earlier requests may lack stacks. `clear_network_requests` clears the selected tab's request records, body cache and initiator maps.                                                                              |
| WebSockets       | The first WebSocket tool starts capture. Lists default to the current document. `includePreservedConnections` includes history, up to three document windows in total with 500 connections each. The page evicts frames at 10,000 frames or 16 MiB of payload, whichever comes first. |

- WebSockets start as `connecting`. A 101 handshake or a text or binary frame in either direction marks a connection `open`. Late events cannot reopen a `closed` connection. `totalUnfiltered` appears when the URL filter excludes connections. Payload previews are limited to 10,000 code units. Binary payloads use Base64.
- `list_network_requests.methods` accepts uppercase enum values. `get_network_request` returns `data.request` with status, timing, headers and available response data, bodies and export hints. Each header section and body preview has a 4,096-byte UTF-8 budget including truncation markers. HTTP and WebSocket JSON previews preserve large integers, duplicate keys and escapes. `save_network_request` exports available data without preview redaction.
- `list_cookies` reads cookies matching the selected page and its HTTP(S) frame URLs, including `HttpOnly`. `list_network_requests(cookieName)` tracks response `Set-Cookie` headers. Other tabs in the browser context can share cookies and origin storage.
- `clear_site_data` requires a running HTTP(S) page. Cookies are cleared by name, domain and path. Partitioned cookies with the same key may be cleared together. Other storage is cleared by origin and `sessionStorage` by frame. Only `clearBrowserCache: true` clears the browser-wide HTTP cache.
- `emulate_device` validates `timezoneId` before applying overrides. An invalid zone returns `INVALID_ARGUMENT` and leaves prior settings intact. `reset: true` excludes all override parameters.

## 5. Evaluation, files and timeouts

While running, `evaluate_script` defaults to the selected frame's isolated world. `mainWorld: true` targets the page's main world. While paused, `frameIndex` selects a stack frame and defaults to the top frame. Passing `mainWorld` fails. Fulfilled promises can return dates and sparse arrays with holes serialized as `null`. Pending promises cannot make progress while paused. Paused async binary results have additional restrictions. `get_paused_info` shows up to 20 variables per non-global scope with 200-code-unit previews, including double-underscore names and `null` values. `scopes[].variables[].value` is display text. `omittedCount` counts variables omitted from that scope.

| Stage                   | Behavior                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Before execution        | `outputFile` undergoes path and overwrite checks. Existing files require `confirmOverwrite: true`. `localFilePath` accepts one absolute path, up to 10 MiB while running or 512 KiB while paused.                                                                                                                                                                                 |
| After execution         | Inline JSON is truncated above 8,192 code units. Buffers and views can be saved as raw bytes, including same-origin cross-frame `ArrayBuffer` values and zero-length views. With `outputFile`, an `undefined` result returns `PRECONDITION_FAILED` and preserves the previous file. A write race or I/O failure can also occur after JS runs.                                     |
| Timeout or cancellation | The default mutex wait limit is 35 seconds. After context resolution, the default execution budget is 35 seconds or 30 seconds for `evaluate_script`. Once cancelled, a late evaluation result cannot start a file save. The lock is held until the operation settles, so responses can arrive after the deadline. Executed JS and I/O already in progress cannot be rolled back. |

`add_init_script` runs registered code on subsequent document loads in the selected tab. Removal affects future loads. Without a path, `take_screenshot` attaches images below 2,000,000 bytes inline and writes images at or above that threshold to a temporary file. `--allowedRoots` restricts caller-supplied file paths. Without it there is no directory allowlist.

## 6. Implementation and maintenance

| Responsibility          | Implementation                                                                                                                                                                                                                                                              |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Startup                 | [main.ts](../src/main.ts) registers tools from [registry.ts](../src/tools/registry.ts) and resolves the browser context on first use.                                                                                                                                       |
| Execution and responses | [executeTool.ts](../src/executeTool.ts) serializes calls, checks URLs, initializes capabilities and validates output. [ToolCallRunner.ts](../src/ToolCallRunner.ts) handles cancellation and draining. [McpResponse.ts](../src/McpResponse.ts) builds successful responses. |
| Targets and collection  | [McpContext.ts](../src/McpContext.ts) coordinates [TargetState](../src/TargetState.ts), [DebuggerContext](../src/DebuggerContext.ts), [HTTP](../src/PageCollector.ts) and [WebSocket](../src/WebSocketCollector.ts) collectors.                                             |
| Tools and domain logic  | [tools](../src/tools) defines inputs and orchestration. [domains](../src/domains) contains queries, coordinate conversions, codecs and rendering.                                                                                                                           |

`npm run docs` builds the local server and generates the [reference](tool-reference.md) from `tools/list`. `npm run docs:check` validates generated content and the tool names and counts in both READMEs. Verify prose and cross-tool behavior against the [Chrome end-to-end suite](../tests/e2e/mcp-e2e.e2e.ts) and update the [Chinese edition](design.md) alongside this one.

[Browser connection](cdp-endpoint.en.md) · [Browser modes](cloak.en.md) · [Capability boundaries](anti-detection-work.en.md)
