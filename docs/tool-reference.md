<!-- AUTO GENERATED DO NOT EDIT - run 'npm run docs' to update-->

# Chrome DevTools MCP Tool Reference

**Total: 32 tools.**

Every tool declares an MCP output schema. Successful calls and errors raised by
tool handlers or runtime operations return `structuredContent` with a stable
envelope: `ok`, `tool`, `summary`, optional machine-readable `data`, and an
`error` object (`code`, `message`, `retryable`) on failure. Protocol-level
input validation errors use the standard MCP/JSON-RPC error response. Text
content is kept for human-readable compatibility.

- **[Navigation automation](#navigation-automation)** (5 tools)
  - [`click_element`](#click_element)
  - [`list_pages`](#list_pages)
  - [`navigate_page`](#navigate_page)
  - [`new_page`](#new_page)
  - [`select_page`](#select_page)
- **[Browser state](#browser-state)** (2 tools)
  - [`clear_site_data`](#clear_site_data)
  - [`list_cookies`](#list_cookies)
- **[Network](#network)** (6 tools)
  - [`clear_network_requests`](#clear_network_requests)
  - [`get_network_request`](#get_network_request)
  - [`get_websocket_messages`](#get_websocket_messages)
  - [`list_network_requests`](#list_network_requests)
  - [`list_websocket_connections`](#list_websocket_connections)
  - [`save_network_request`](#save_network_request)
- **[Debugging](#debugging)** (4 tools)
  - [`evaluate_script`](#evaluate_script)
  - [`list_frames`](#list_frames)
  - [`select_frame`](#select_frame)
  - [`take_screenshot`](#take_screenshot)
- **[JS Reverse Engineering](#js-reverse-engineering)** (15 tools)
  - [`add_init_script`](#add_init_script)
  - [`break_on_xhr`](#break_on_xhr)
  - [`get_paused_info`](#get_paused_info)
  - [`get_request_initiator`](#get_request_initiator)
  - [`get_script_source`](#get_script_source)
  - [`list_breakpoints`](#list_breakpoints)
  - [`list_init_scripts`](#list_init_scripts)
  - [`list_scripts`](#list_scripts)
  - [`pause_or_resume`](#pause_or_resume)
  - [`remove_breakpoint`](#remove_breakpoint)
  - [`remove_init_script`](#remove_init_script)
  - [`save_script_source`](#save_script_source)
  - [`search_in_sources`](#search_in_sources)
  - [`set_breakpoint`](#set_breakpoint)
  - [`step`](#step)

## Navigation automation

### `click_element`

**Description:** Performs one verified, auditable click in the currently selected frame. Use it when the task requires activating a known button, link, or control after selecting the correct page/frame and identifying a CSS selector; it is the preferred minimal interaction primitive over arbitrary [`evaluate_script`](#evaluate_script) code. It does not discover elements, type text, or silently guess among matches: the selector must resolve to exactly one element unless index is explicit, and the chosen element must be visible. A click can submit data, navigate, or trigger external effects, so confirm=true is required and the result reports the exact resolved element.

**Parameters:**

- **button** (enum: "left", "middle", "right") _(optional)_: Mouse button. Defaults to left.
- **index** (integer) _(optional)_: Explicit zero-based match index. Required when the selector matches more than one element.
- **modifiers** (array) _(optional)_: Optional keyboard modifiers held during the click.
- **selector** (string) **(required)**: CSS selector evaluated only in the currently selected frame. Use [`select_frame`](#select_frame) first when the target is inside an iframe.
- **timeout** (integer) _(optional)_: Maximum wait time in milliseconds. If set to 0, the default timeout will be used.

---

### `list_pages`

**Description:** Lists open browser pages with snapshot indices and selection state. Read-only; indices may shift when pages open or close.

**Parameters:**

- **pageIdx** (integer) _(optional)_: Page number (0-based). Defaults to 0.
- **pageSize** (integer) _(optional)_: Maximum items per page. Defaults to 20.

---

### `navigate_page`

**Description:** Navigates, reloads, or moves through history in the currently selected page. Use it to reproduce requests, trigger configured breakpoints, refresh scripts, or continue a workflow in the same tab; use [`new_page`](#new_page) when a separate tab is required. It does not clear cookies, storage, cache, or site data, so call [`clear_site_data`](#clear_site_data) first only when a clean replay is intended. It waits for DOMContentLoaded rather than every background resource; if a breakpoint pauses loading, use [`get_paused_info`](#get_paused_info) and then [`pause_or_resume`](#pause_or_resume)(action="resume"). Navigation invalidates old script IDs, while tracked URL and XHR/Fetch breakpoints are restored when possible.

**Parameters:**

- **referer** (string) _(optional)_: Optional Referer header value for type=url. Omit to send no spoofed Referer. Invalid for back, forward, or reload.
- **timeout** (integer) _(optional)_: Maximum wait time in milliseconds. If set to 0, the default timeout will be used.
- **type** (enum: "url", "back", "forward", "reload") _(optional)_: Navigation action for the selected page: url, back, forward, or reload. Use type=url together with url; omit type only when url is provided.
- **url** (string) _(optional)_: Target URL for type=url. Do not pass it for back, forward, or reload.

---

### `new_page`

**Description:** Opens a separate browser page for a URL, reusing an existing about:blank startup tab when available. Use this when the task needs another tab or should preserve the currently selected page; use [`navigate_page`](#navigate_page) to change the URL in the existing selected page instead. It waits for DOMContentLoaded, not every background resource, and then makes the opened page the target for later tools. It preserves cookies, storage, cache, and other browser state; use [`clear_site_data`](#clear_site_data) separately when a clean replay is required.

**Parameters:**

- **referer** (string) _(optional)_: Optional Referer header value sent with the navigation request. Omit to send no spoofed Referer.
- **timeout** (integer) _(optional)_: Maximum wait time in milliseconds. If set to 0, the default timeout will be used.
- **url** (string) **(required)**: Absolute URL to load in a separate or reusable blank page. Use [`navigate_page`](#navigate_page) instead when the current selected page should be reused.

---

### `select_page`

**Description:** Selects an open browser page by snapshot index from [`list_pages`](#list_pages) as the active target for subsequent tools. Does not navigate or open tabs.

**Parameters:**

- **pageIdx** (integer) **(required)**: Zero-based page index from [`list_pages`](#list_pages). Indices may shift when pages open or close.

---

## Browser state

### `clear_site_data`

**Description:** Irreversibly clear browser state after confirm=true to create a clean replay environment for the selected page. Use this before replaying login, session creation, storage initialization, or other state-dependent flows; do not use it to inspect cookies or determine which response set one. For cookie provenance, including HttpOnly, Secure, and SameSite attributes, use [`list_network_requests`](#list_network_requests) with cookieName first. Cleanup covers cookies affecting the selected page's HTTP(S) frames—including HttpOnly and Secure cookies through the browser context—persistent storage for those frame origins, and each HTTP(S) frame's sessionStorage. It does not reload the page. The browser HTTP cache is global and is preserved by default; set clearBrowserCache=true only when that wider cross-page effect is explicitly intended.

**Parameters:**

- **clearBrowserCache** (boolean) _(optional)_: Also clear the browser-wide HTTP cache. Leave false for site-scoped replay cleanup. Setting true has a wider global effect on every page and origin in this browser, not only the selected page or its frame origins.

---

### `list_cookies`

**Description:** Lists effective browser cookies matching the selected page and its HTTP(S) frames, including HttpOnly, Secure, SameSite, expiry, and partitioned cookies not visible via document.cookie. Read-only. Requires an http(s) selected page.

**Parameters:**

- **domain** (string) _(optional)_: Optional case-insensitive substring matched against cookie domain.
- **name** (string) _(optional)_: Optional exact cookie name filter.
- **pageIdx** (integer) _(optional)_: Page number (0-based). Defaults to 0.
- **pageSize** (integer) _(optional)_: Maximum items per page. Defaults to 20.

---

## Network

### `clear_network_requests`

**Description:** Irreversibly discards the in-memory HTTP(S) request queue, cached response bodies, and initiator maps for the selected page. Does not alter cookies, HTTP cache, site storage, or WebSocket capture. Previously issued reqids are never reused.

**Parameters:** None

---

### `get_network_request`

**Description:** Returns bounded inline details (timing, headers, Set-Cookie previews, request/response body previews, redirect chain, failure status) for one retained HTTP(S) request by reqid. Read-only. Inline headers and bodies are truncated at 4096 bytes and sensitive headers may be redacted; pending requests omit response data.

**Parameters:**

- **reqid** (integer) **(required)**: Stable positive request ID from [`list_network_requests`](#list_network_requests).

---

### `get_websocket_messages`

**Description:** Reads retained bidirectional frames or payload-pattern groups for one WebSocket connection by wsid. Read-only. Capture is lazy and non-retroactive; retained frames are evicted under count/byte budgets and keep monotonic stable frame indices. Inline payloads are bounded to 10,000 characters.

**Parameters:**

- **analyze** (boolean) _(optional)_: Group retained frames by payload pattern/fingerprint. Mutually exclusive with frameIndex, groupId, and includePayload.
- **direction** (enum: "sent", "received") _(optional)_: Restrict frame listing, group listing, or pattern analysis to "sent" or "received" frames. Invalid with frameIndex.
- **frameIndex** (integer) _(optional)_: Return one retained frame by stable frame index (not page-relative offset). Mutually exclusive with analyze, groupId, direction, includePayload, pageSize, and pageIdx.
- **groupId** (string) _(optional)_: List retained frames belonging to a pattern group ID (e.g. A, B, C). Grouping is computed over the same direction filter. Mutually exclusive with analyze and frameIndex.
- **includePayload** (boolean) _(optional)_: Include payload previews (up to 10,000 chars) for frames on the current page in frame-list or group-list mode. Invalid with analyze or frameIndex.
- **pageIdx** (integer) _(optional)_: Zero-based page index (default: 0). Invalid with frameIndex.
- **pageSize** (integer) _(optional)_: Items per page (frames or analysis groups; default: 10). Invalid with frameIndex.
- **wsid** (integer) **(required)**: Stable WebSocket connection ID from [`list_websocket_connections`](#list_websocket_connections).

---

### `list_network_requests`

**Description:** Lists and filters captured HTTP(S) requests for the selected page, or traces oldest-first response Set-Cookie updates for an exact cookieName. Read-only. Capture starts on attachment and is not retroactive; retained requests survive navigation in a 5000-request FIFO queue. Filters combine with AND; multiple values within methods or resourceTypes combine with OR. cookieName inspects response Set-Cookie headers only (including HttpOnly/Secure/SameSite) and never outbound Cookie headers. Represents HTTP upgrade requests only, not WebSocket frames.

**Parameters:**

- **cookieName** (string) _(optional)_: Exact cookie name matched against response Set-Cookie headers (oldest-first). Does not match outbound Cookie request headers.
- **methods** (array) _(optional)_: HTTP verbs to match (case-insensitive, OR-ed). Distinct from resourceTypes.
- **pageIdx** (integer) _(optional)_: Page number (0-based). Defaults to 0.
- **pageSize** (integer) _(optional)_: Maximum items per page. Defaults to 20.
- **resourceTypes** (array) _(optional)_: Resource categories to match (OR-ed). Distinct from methods.
- **urlFilter** (string) _(optional)_: Case-insensitive substring matched against request URLs.

---

### `list_websocket_connections`

**Description:** Lists captured WebSocket connections for the selected page with stable wsids, status, and frame counts. Read-only. WebSocket capture starts lazily on first WebSocket tool use and is not retroactive.

**Parameters:**

- **includePreservedConnections** (boolean) _(optional)_: Include WebSocket connections preserved from up to the last three navigations (default: false).
- **pageIdx** (integer) _(optional)_: Zero-based page index (default: 0).
- **pageSize** (integer) _(optional)_: Maximum connections per page (default: 10).
- **urlFilter** (string) _(optional)_: Case-insensitive substring matched against WebSocket URLs.

---

### `save_network_request`

**Description:** Exports exact, unredacted, non-truncated data for one retained HTTP(S) request to a local file. Subject to --allowedRoots when configured. Fails with PRECONDITION_FAILED if response-side data is requested while the request is still pending.

**Parameters:**

- **confirmOverwrite** (boolean) _(optional)_: Must be true to overwrite an existing filePath. New files do not require confirmation.
- **filePath** (string) **(required)**: Destination path, absolute or relative to the server working directory. Subject to --allowedRoots.
- **part** (enum: "all", "responseHeaders", "responseBody", "requestBody", "queryParams") _(optional)_: Data slice to write: "all" (JSON bundle), "responseHeaders" (full headers + repeated Set-Cookie), "responseBody" (raw bytes), "requestBody" (raw bytes), or "queryParams" (parsed JSON). Defaults to "all".
- **reqid** (integer) **(required)**: Stable positive request ID from [`list_network_requests`](#list_network_requests).

---

## Debugging

### `evaluate_script`

**Description:** Evaluates one focused JavaScript function for DOM/page state, web storage, page-defined globals, a paused-frame expression, or browser-side processing of one local file. Use it when those runtime values are the goal and no narrower evidence tool applies. Do not use document.cookie or page evaluation to investigate HttpOnly/Secure cookies, Set-Cookie provenance, or captured HTTP evidence; use [`list_network_requests`](#list_network_requests) with cookieName/reqid, and use [`search_in_sources`](#search_in_sources)/[`get_script_source`](#get_script_source) for source discovery. While running, evaluation uses the selected frame's isolated world by default or its page main world with mainWorld=true; while paused, it always uses the chosen call frame and ignores mainWorld. Call [`get_paused_info`](#get_paused_info) before paused evaluation, then [`step`](#step) or resume when finished. Arbitrary code can change page/external state and requires confirm=true; inline results are bounded, so use outputFile for exact large or binary results.

**Parameters:**

- **confirmOverwrite** (boolean) _(optional)_: Must be true to overwrite an existing outputFile. Invalid unless outputFile is provided.
- **frameIndex** (integer) _(optional)_: Paused mode only: zero-based call frame index from [`get_paused_info`](#get_paused_info) (default: 0 while paused). Invalid while execution is running.
- **function** (string) **(required)**: JavaScript function declaration invoked by the tool, for example `() => document.title` or `async () => await Promise.resolve(location.href)`. Return JSON-serializable data; ArrayBuffer/typed arrays require outputFile for exact bytes. With localFilePath, accept `async ({localFile}) => ...` and read localFile.text for UTF-8 or localFile.base64 for exact bytes.
- **localFilePath** (string) _(optional)_: Absolute path to one host file passed as localFile; the browser never reads the path directly. Running-page input is limited to 10 MiB, while paused call-frame input remains limited to 512 KiB. Relative paths, file:// URLs, globs, ~, and directories are rejected, access is subject to --allowedRoots, and file contents may expose sensitive host data.
- **mainWorld** (boolean) _(optional)_: Running-page mode only: false (default) uses the selected frame's isolated world; true uses its page main world. Invalid while execution is paused.
- **outputFile** (string) _(optional)_: Save the exact result locally instead of returning bounded inline content. JSON-serializable values are written as JSON text and ArrayBuffer/typed arrays as raw bytes; the returned filename is resolved and subject to --allowedRoots.

---

### `list_frames`

**Description:** Lists frames (main frame and iframes) in the currently selected page with snapshot indices, URLs, names, nesting depth, and selection state. Read-only; indices may shift on navigation or frame attachment/detachment.

**Parameters:**

- **pageIdx** (integer) _(optional)_: Page number (0-based). Defaults to 0.
- **pageSize** (integer) _(optional)_: Maximum items per page. Defaults to 20.

---

### `select_frame`

**Description:** Selects a frame within the currently selected page by snapshot index from [`list_frames`](#list_frames) as the target for subsequent frame-aware tools; index 0 restores the main frame. Does not switch browser pages or force Debugger activation.

**Parameters:**

- **frameIdx** (integer) **(required)**: Zero-based frame index from [`list_frames`](#list_frames); 0 selects the main frame.

---

### `take_screenshot`

**Description:** Captures the visual state of the currently selected page. Use it to verify page layout, visible UI state, selector targets, in-page dialogs/modals, or the effect of a navigation/click; it is not a substitute for DOM values, network evidence, or script inspection. By default it returns the visible viewport, while fullPage=true captures the whole document; oversized captures may be saved as a temporary artifact instead of attached. Pass filePath for a reusable local artifact; existing files require confirmOverwrite=true and remain subject to --allowedRoots.

**Parameters:**

- **confirmOverwrite** (boolean) _(optional)_: Must be true when filePath already exists. New files do not require confirmation.
- **filePath** (string) _(optional)_: Optional absolute or working-directory-relative path for a reusable screenshot artifact. Omit it to attach the image directly. Subject to --allowedRoots when configured.
- **format** (enum: "png", "jpeg") _(optional)_: Image format for the attachment or saved file. Defaults to png; use jpeg when smaller lossy output is preferred.
- **fullPage** (boolean) _(optional)_: Capture the entire scrollable document when true; leave false or omit it for the currently visible viewport.
- **quality** (number) _(optional)_: Compression quality for JPEG format (0-100). Higher values mean better quality but larger file sizes. Ignored for PNG format.

---

## JS Reverse Engineering

### `add_init_script`

**Description:** Registers a JavaScript snippet via CDP Page.addScriptToEvaluateOnNewDocument to run in the main world before any document scripts on future navigations or reloads of the selected page. Not retroactive to the currently loaded document and scoped to the selected page only.

**Parameters:**

- **name** (string) _(optional)_: Optional label shown in [`list_init_scripts`](#list_init_scripts).
- **source** (string) **(required)**: JavaScript source executed before document scripts on future navigations/reloads of the selected page.

---

### `break_on_xhr`

**Description:** Sets a URL-substring breakpoint for a future XHR/Fetch when runtime request arguments, local variables, or payload construction must be inspected. For an already captured request, call [`get_request_initiator`](#get_request_initiator) first because it is non-pausing; use this only when that evidence is insufficient. Set it before reproducing the user action—it does not inspect past traffic—then call [`get_paused_info`](#get_paused_info)/[`evaluate_script`](#evaluate_script) and finally [`step`](#step) or resume. The URL pattern identifies this breakpoint for [`list_breakpoints`](#list_breakpoints) and [`remove_breakpoint`](#remove_breakpoint)(action="remove_xhr").

**Parameters:**

- **url** (string) **(required)**: Case-sensitive URL substring matched against future XHR/Fetch requests. Prefer a narrow endpoint path from [`list_network_requests`](#list_network_requests); retain the exact string to remove the breakpoint later.

---

### `get_paused_info`

**Description:** Inspects the current call stack, source locations, and selected call-frame scopes after a code/XHR breakpoint or explicit pause has stopped execution. It neither creates a pause nor resumes one. Returned frameIndex values and callFrameIds belong only to the current pause and expire after any [`step`](#step) or resume; use [`evaluate_script`](#evaluate_script) with frameIndex for a focused expression, then [`step`](#step) or [`pause_or_resume`](#pause_or_resume)(action="resume").

**Parameters:**

- **frameIndex** (integer) _(optional)_: Zero-based call frame index whose scopes are read (default: 0 when includeScopes=true). Invalid when includeScopes=false.
- **includeScopes** (boolean) _(optional)_: Include bounded variables from the selected call frame (default: true). Set false to return only the call stack and pause metadata.
- **maxScopeDepth** (integer) _(optional)_: Scope depth for frameIndex (default: 2 when includeScopes=true): 1=local, 2=+closure, 3+=other non-global scopes. Invalid when includeScopes=false.

---

### `get_request_initiator`

**Description:** Non-pausing first action for tracing which JavaScript initiated a retained HTTP request when CDP initiator evidence was active. Pass the reqid from [`list_network_requests`](#list_network_requests); because initiator capture starts lazily and is not retroactive, an older request may have no stack—in that case reproduce the action and inspect the new reqid, or set [`break_on_xhr`](#break_on_xhr) before reproduction when runtime values are required. If the captured stack identifies the code, inspect its URL/location with [`get_script_source`](#get_script_source). If arguments, locals, or a dynamically built payload are still needed, use [`break_on_xhr`](#break_on_xhr), reproduce, then call [`get_paused_info`](#get_paused_info) or [`evaluate_script`](#evaluate_script) before stepping or resuming. This tool only reads retained evidence and does not pause or reproduce the request.

**Parameters:**

- **reqid** (integer) **(required)**: Stable numeric reqid returned by [`list_network_requests`](#list_network_requests) (not a raw CDP request ID).

---

### `get_script_source`

**Description:** Reads a small source region around a search match, paused location, or known statement without executing or pausing the page. Select by URL when available because URL-backed scripts can be resolved again after navigation; use the debugger-context-scoped scriptId only for current inline/eval scripts. Use line ranges for normal source and offset/length for minified single-line bundles. For a whole, minified, or WASM source, use [`save_script_source`](#save_script_source); to observe runtime values next, call set_breakpoint_on_text against the original loaded source.

**Parameters:**

- **endLine** (integer) _(optional)_: Inclusive 1-based end line for a bounded multi-line snippet. Omit both line bounds and use offset/length for a minified single-line bundle.
- **length** (integer) _(optional)_: Maximum characters to return from offset (default: 1000 when offset is provided). Invalid unless offset is provided.
- **offset** (integer) _(optional)_: Zero-based character offset into the original source. Use for a bounded read of minified single-line code when line ranges would be too large.
- **scriptId** (string) _(optional)_: Debugger-context-scoped script ID from [`list_scripts`](#list_scripts), [`search_in_sources`](#search_in_sources), or paused information. Required for unnamed inline/eval scripts, but invalid after reload, navigation, or debugger target/frame change; prefer url for external scripts.
- **startLine** (integer) _(optional)_: Inclusive 1-based start line, typically copied from [`search_in_sources`](#search_in_sources) or paused information. Use with endLine for normal multi-line source.
- **url** (string) _(optional)_: URL from [`list_scripts`](#list_scripts), [`search_in_sources`](#search_in_sources), or a call stack. Preferred stable selector for URL-backed scripts; resolution tries an exact match before a substring match, so provide enough of the URL to avoid ambiguity.

---

### `list_breakpoints`

**Description:** Inspects code and XHR/Fetch breakpoints managed by this MCP session before reproducing an action or cleaning up debugger state. Returns current code breakpointIds and the exact XHR URL patterns needed by [`remove_breakpoint`](#remove_breakpoint); URL-backed definitions are restored after navigation when possible, but a rebuilt debugger session may assign new IDs. This does not show why or where execution is currently paused—use [`get_paused_info`](#get_paused_info) for the active call stack.

**Parameters:**

- **pageIdx** (integer) _(optional)_: Page number (0-based). Defaults to 0.
- **pageSize** (integer) _(optional)_: Maximum items per page. Defaults to 20.

---

### `list_init_scripts`

**Description:** Lists MCP-registered pre-load init scripts currently active on the selected page. Read-only.

**Parameters:**

- **pageIdx** (integer) _(optional)_: Page number (0-based). Defaults to 0.
- **pageSize** (integer) _(optional)_: Maximum items per page. Defaults to 20.

---

### `list_scripts`

**Description:** Discovers JavaScript currently loaded in the selected debugger context—the main frame by default, or the frame chosen with [`select_frame`](#select_frame). Use [`select_frame`](#select_frame) first for iframe-specific source/debugger work. Includes external, inline, and eval scripts in that context; if you already know a function name, endpoint, or code literal, use [`search_in_sources`](#search_in_sources) instead. Each result includes a context-scoped scriptId that expires on reload, navigation, or debugger target change and, for external scripts, a URL that is the preferred selector for [`get_script_source`](#get_script_source) or [`save_script_source`](#save_script_source).

**Parameters:**

- **filter** (string) _(optional)_: Case-insensitive URL substring used to narrow external scripts. It does not search source text or match unnamed inline/eval scripts; use [`search_in_sources`](#search_in_sources) for code-content queries.
- **pageIdx** (integer) _(optional)_: Page number (0-based). Defaults to 0.
- **pageSize** (integer) _(optional)_: Maximum items per page. Defaults to 20.

---

### `pause_or_resume`

**Description:** Explicitly requests an immediate pause or resumes an existing paused execution; it never toggles implicitly. Use a code breakpoint or [`break_on_xhr`](#break_on_xhr) instead when a specific statement/request should stop, and use [`get_paused_info`](#get_paused_info) before resuming if evidence must be collected. Resuming invalidates current callFrameIds and frame indices.

**Parameters:**

- **action** (enum: "pause", "resume") **(required)**: Use "pause" only while running, or "resume" only after a breakpoint/manual pause. Resume after [`get_paused_info`](#get_paused_info)/[`evaluate_script`](#evaluate_script)/[`step`](#step) inspection is complete.

---

### `remove_breakpoint`

**Description:** Removes a known code breakpoint, XHR/Fetch breakpoint, or every MCP-managed breakpoint after explicit confirmation. Use breakpointId from set_breakpoint_on_text/[`list_breakpoints`](#list_breakpoints) for remove_code, or reuse the exact URL pattern from [`break_on_xhr`](#break_on_xhr)/[`list_breakpoints`](#list_breakpoints) for remove_xhr. Removal does not resume an already paused page; call [`pause_or_resume`](#pause_or_resume)(action="resume") separately after inspection.

**Parameters:**

- **action** (enum: "remove_code", "remove_xhr", "remove_all") **(required)**: Required removal mode: remove_code needs breakpointId, remove_xhr needs url, and remove_all removes both kinds.
- **breakpointId** (string) _(optional)_: Current breakpoint ID returned by set_breakpoint_on_text or [`list_breakpoints`](#list_breakpoints). Used only with action="remove_code"; list again after a debugger/page-session rebuild because restoration may assign a new ID.
- **url** (string) _(optional)_: Exact URL substring pattern previously passed to [`break_on_xhr`](#break_on_xhr) or returned by [`list_breakpoints`](#list_breakpoints) (may be empty string if set with ""). Used only with action="remove_xhr".

---

### `remove_init_script`

**Description:** Removes one MCP-registered init script by id or all init scripts on the selected page. Does not undo effects already executed in the current document.

**Parameters:**

- **all** (boolean) _(optional)_: Set true to remove all init scripts registered on the selected page. Mutually exclusive with id.
- **id** (string) _(optional)_: Identifier returned by [`add_init_script`](#add_init_script) or [`list_init_scripts`](#list_init_scripts). Mutually exclusive with all=true.

---

### `save_script_source`

**Description:** Saves one complete JavaScript or WASM source for local inspection when an inline snippet is insufficient, especially for large or minified bundles. Prefer [`get_script_source`](#get_script_source) for a small known region and [`search_in_sources`](#search_in_sources) to locate text across loaded scripts first. With format=true, destinations using a supported JavaScript/TypeScript extension are formatted by default; other extensions preserve raw source, and formatted line numbers may differ from the live page. Use distinctive text plus the original URL with set_breakpoint_on_text for runtime debugging. The returned filename is the resolved local path, while scriptId remains scoped to the current debugger context.

**Parameters:**

- **confirmOverwrite** (boolean) _(optional)_: Set true only to authorize replacing an existing filePath. A new file does not require overwrite confirmation.
- **filePath** (string) **(required)**: Destination path for the complete source, absolute or relative to the server working directory and subject to --allowedRoots. A JavaScript/TypeScript extension enables formatting; use .wasm for bytecode or another extension to preserve raw text.
- **format** (boolean) _(optional)_: Format supported JavaScript/TypeScript extensions for readability (default: true). Set false when exact source bytes or original line layout matter; formatted line numbers cannot be used as live breakpoint locations.
- **scriptId** (string) _(optional)_: Debugger-context-scoped script ID from [`list_scripts`](#list_scripts) or [`search_in_sources`](#search_in_sources). Use for unnamed inline/eval scripts; it becomes invalid after reload, navigation, or debugger target/frame change.
- **url** (string) _(optional)_: URL from [`list_scripts`](#list_scripts), [`search_in_sources`](#search_in_sources), or a call stack. Preferred over scriptId because it can be resolved again after navigation; exact match is tried before substring match.

---

### `search_in_sources`

**Description:** Finds a known function name, endpoint, string literal, token, or code pattern in JavaScript loaded by the selected debugger context—the main frame by default, or the frame chosen with [`select_frame`](#select_frame). It searches external, inline/eval, and minified sources in that context without executing or pausing the page, returning 1-based lines plus context-scoped scriptIds; URLs are the preferred selectors for URL-backed matches. Use [`select_frame`](#select_frame) first for iframe-specific source work, [`get_script_source`](#get_script_source) for nearby context, [`save_script_source`](#save_script_source) for a whole bundle, or set_breakpoint_on_text when runtime values are needed. For a known captured request, prefer [`get_request_initiator`](#get_request_initiator) before a broad source search.

**Parameters:**

- **caseSensitive** (boolean) _(optional)_: Match case exactly when true. Leave false for discovery; set true when choosing exact code text for a breakpoint.
- **excludeMinified** (boolean) _(optional)_: Skip sources with very long lines when true. Keep the default false for reverse engineering because relevant code often exists only in compressed bundles.
- **isRegex** (boolean) _(optional)_: Interpret query as a regular expression when true. Leave false for literal endpoint, token, and code-text searches.
- **maxLineLength** (integer) _(optional)_: Maximum characters in each matched-line preview (default: 150).
- **maxResults** (integer) _(optional)_: Maximum matches to return (default: 30).
- **query** (string) **(required)**: Source text to locate, or a regular-expression pattern when isRegex=true. Prefer a distinctive function name, endpoint, property, or literal that can also anchor set_breakpoint_on_text.
- **urlFilter** (string) _(optional)_: Case-insensitive script-URL substring used to narrow matches to a known bundle or domain. It excludes unnamed inline/eval scripts.

---

### `set_breakpoint`

**Description:** Sets a code breakpoint in the selected debugger context using exactly one locator mode: (1) url + lineNumber (+ columnNumber) for a restorable URL-backed breakpoint, (2) scriptId + lineNumber (+ columnNumber) for an inline/eval/VM script (does not survive navigation), or (3) text (+ optional urlFilter, occurrence) matched case-sensitively in loaded scripts. Lines are 1-based; columns are 0-based.

**Parameters:**

- **columnNumber** (integer) _(optional)_: Zero-based column number (default: 0 in url/scriptId mode). Invalid with text.
- **condition** (string) _(optional)_: Optional synchronous JS expression evaluated at the breakpoint; pauses only when truthy.
- **lineNumber** (integer) _(optional)_: One-based line number. Required with url or scriptId; invalid with text.
- **occurrence** (integer) _(optional)_: One-based match occurrence in text mode (default: 1). Invalid unless text is provided.
- **scriptId** (string) _(optional)_: Debugger-context script ID (supports inline/eval/VM scripts; invalidated on navigation). Requires lineNumber. Mutually exclusive with url, text, urlFilter, and occurrence.
- **text** (string) _(optional)_: Exact case-sensitive source text to locate and break on. Mutually exclusive with url, scriptId, lineNumber, and columnNumber.
- **url** (string) _(optional)_: Exact script URL for a restorable URL-backed breakpoint. Requires lineNumber. Mutually exclusive with scriptId, text, urlFilter, and occurrence.
- **urlFilter** (string) _(optional)_: Case-insensitive URL substring limiting candidate scripts in text mode. Invalid unless text is provided.

---

### `step`

**Description:** Advances JavaScript execution by one debugger operation from an existing pause and returns the next stopped call frame with concise source context. Use after [`get_paused_info`](#get_paused_info) or [`evaluate_script`](#evaluate_script) when control flow still needs tracing; it cannot start from running execution. Each advance invalidates prior callFrameIds, so inspect the new pause again as needed, then use [`pause_or_resume`](#pause_or_resume)(action="resume") to finish.

**Parameters:**

- **direction** (enum: "over", "into", "out") **(required)**: Choose "over" for the next statement without entering calls, "into" to follow a call, or "out" to continue until the current function returns.

---

## CLI Configuration

- **`--browserUrl`, `-u`**
  Connect to a running Chrome instance via CDP HTTP endpoint (e.g., http://127.0.0.1:9222). The MCP will probe the endpoint to find the WebSocket debugger URL.
  - **Type:** string

- **`--isolated`**
  Create a temporary user-data-dir that is auto-cleaned when the browser closes. Use this for runs where you do NOT want cookies/localStorage to persist into your default profile.
  - **Type:** boolean
  - **Default:** `false`

- **`--logFile`**
  Path to a 0600 regular file for js-reverse-mcp debug logs. Use DEBUG=mcp:_ for verbose MCP logs; never use DEBUG=_ because browser protocol logs can contain page data, cookies, scripts, and credentials.
  - **Type:** string

- **`--allowedRoots`**
  Optional directories that local-file tools may read from or write to. Repeat the flag for multiple roots. Roots are resolved at startup and symlink escapes are rejected. While configured, file:, view-source:file:, and filesystem:file: browser pages are disabled. When omitted, local-file access is unrestricted and a security warning is printed.
  - **Type:** string[]

- **`--cloak`**
  Use CloakBrowser stealth-patched Chromium instead of system Chrome. Adds source-level fingerprint patches (canvas/WebGL/audio/GPU). Binary auto-downloads (~200MB) on first use. Identity is persisted per profile in <profile>/.cloak-seed.
  - **Type:** boolean
