<!-- AUTO GENERATED DO NOT EDIT - run 'npm run docs' to update-->

# JS Reverse MCP Tool Reference

**Total: 41 tools.**

This reference is generated from the local server's `tools/list` response and CLI definitions.
See the [runtime guide](design.en.md) or [中文设计文档](design.md) for target lifetimes, capture windows and side effects.

- On success, `structuredContent` contains `ok: true`, `tool`, `summary` and `data`. Each entry below lists the top-level fields of `data`. A trailing `?` marks a field the schema allows the server to omit. It is not part of the field name.
- On a handler or runtime error, `isError` is true and `structuredContent` contains `ok: false`, `tool`, `summary` and `error` with `code`, `message` and `retryable`. MCP input validation can fail earlier with a JSON-RPC error.
- `readOnlyHint` is the server's MCP annotation. A read can still start collection or attach the debugger.

## Tool index

- **[Navigation automation](#navigation-automation)** (9 tools)
  - [`click_element`](#click_element)
  - [`close_browser`](#close_browser)
  - [`close_page`](#close_page)
  - [`fill_element`](#fill_element)
  - [`list_pages`](#list_pages)
  - [`navigate_page`](#navigate_page)
  - [`new_page`](#new_page)
  - [`press_key`](#press_key)
  - [`select_page`](#select_page)
- **[Browser state](#browser-state)** (3 tools)
  - [`clear_site_data`](#clear_site_data)
  - [`emulate_device`](#emulate_device)
  - [`list_cookies`](#list_cookies)
- **[Network](#network)** (7 tools)
  - [`clear_network_requests`](#clear_network_requests)
  - [`get_network_request`](#get_network_request)
  - [`get_websocket_messages`](#get_websocket_messages)
  - [`list_network_requests`](#list_network_requests)
  - [`list_websocket_connections`](#list_websocket_connections)
  - [`save_network_request`](#save_network_request)
  - [`set_blocked_urls`](#set_blocked_urls)
- **[Debugging](#debugging)** (4 tools)
  - [`evaluate_script`](#evaluate_script)
  - [`list_frames`](#list_frames)
  - [`select_frame`](#select_frame)
  - [`take_screenshot`](#take_screenshot)
- **[JS Reverse Engineering](#js-reverse-engineering)** (18 tools)
  - [`add_init_script`](#add_init_script)
  - [`break_on_dom`](#break_on_dom)
  - [`break_on_event`](#break_on_event)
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
  - [`set_pause_on_exceptions`](#set_pause_on_exceptions)
  - [`step`](#step)

## Navigation automation

### `click_element`

**Description:** Dispatches one real CDP mouse click (isTrusted=true). Pass selector to click a single visible element in the selected frame (pierces open and closed shadow roots when selector starts inside the shadow tree; fails with CONFLICT on multiple matches without index or PRECONDITION_FAILED if not visible), OR pass both x and y (mutually exclusive with selector and index) to click top-level CSS viewport coordinates on the selected page (useful for canvas/WebGL or selector-less shadow hit layers; coordinates are always top-page CSS pixels even when an iframe is selected).

**Result fields** · `readOnlyHint=false`

`action`, `selector`?, `index`?, `matchedCount`?, `element`?, `x`?, `y`?, `paused`?

**Parameters:**

- **button** (enum: "left", "middle", "right") _(optional)_: Mouse button (default: "left").
- **index** (integer) _(optional)_: Zero-based match index. Required when selector matches more than one element; invalid without selector.
- **modifiers** (array of "Alt", "Control", "ControlOrMeta", "Meta", "Shift") _(optional)_: Optional keyboard modifiers held during the click.
- **selector** (string) _(optional)_: CSS selector evaluated in the selected frame (pierces open/closed shadow roots when starting inside the shadow tree, without host ancestors). Mutually exclusive with x and y.
- **timeout** (integer) _(optional)_: Maximum wait time in milliseconds. If set to 0, the default timeout will be used.
- **x** (number) _(optional)_: Top-level page CSS viewport X coordinate in pixels (must be paired with y; mutually exclusive with selector and index). Always relative to the selected page viewport, even if an iframe is selected.
- **y** (number) _(optional)_: Top-level page CSS viewport Y coordinate in pixels (must be paired with x; mutually exclusive with selector and index). Always relative to the selected page viewport, even if an iframe is selected.

---

### `close_browser`

**Description:** Closes the active MCP browser session (shutting down the launched Chrome instance and releasing its persistent profile lock, or disconnecting the CDP transport when attached via --browserUrl) and resets in-memory session state without lazily launching a browser when none is open. Subsequent browser tools automatically start or reconnect a fresh session.

**Result fields** · `readOnlyHint=false`

`closed`, `mode`

**Parameters:** None

---

### `close_page`

**Description:** Closes an open browser tab by snapshot index from [`list_pages`](#list_pages) (or the currently selected page when pageIdx is omitted) and updates selection to a remaining open page. Indices shift after closing. Fails with PRECONDITION_FAILED if only one page remains open (use [`close_browser`](#close_browser) to shut down the browser session).

**Result fields** · `readOnlyHint=false`

`pages`, `pagination`, `selectedFrame`?, `frameSelectionInvalidated`?, `closedPageIdx`, `closedUrl`

**Parameters:**

- **pageIdx** (integer) _(optional)_: Zero-based page index from [`list_pages`](#list_pages) to close. Omit to close the currently selected page.

---

### `fill_element`

**Description:** Focuses one visible editable element in the selected frame and inputs text via real CDP events (isTrusted=true). Replaces existing value by default (clear=true); clear=false appends keystrokes without clearing and requires a non-empty value. A focus change or value mismatch can return CONFLICT after partial input. Fails with CONFLICT on multiple matches unless index is set, or PRECONDITION_FAILED if not visible or not editable.

**Result fields** · `readOnlyHint=false`

`action`, `selector`, `index`, `matchedCount`, `charLength`, `cleared`, `element`, `paused`?

**Parameters:**

- **clear** (boolean) _(optional)_: Replace existing value when true (default); append keystrokes when false.
- **index** (integer) _(optional)_: Zero-based match index. Required when selector matches more than one element.
- **selector** (string) **(required)**: CSS selector evaluated in the selected frame (pierces open/closed shadow roots when starting inside the shadow tree, without host ancestors).
- **timeout** (integer) _(optional)_: Maximum wait time in milliseconds. If set to 0, the default timeout will be used.
- **value** (string) **(required)**: Text to input. Empty string is valid only when clear=true (clears the field).

---

### `list_pages`

**Description:** Lists open browser pages with snapshot indices and selection state. Read-only; indices may shift when pages open or close.

**Result fields** · `readOnlyHint=true`

`pages`, `pagination`, `selectedFrame`?, `frameSelectionInvalidated`?

**Parameters:**

- **pageIdx** (integer) _(optional)_: Page number (0-based). Defaults to 0.
- **pageSize** (integer) _(optional)_: Maximum items per page. Defaults to 20.

---

### `navigate_page`

**Description:** Navigates, reloads, or moves history in the selected page. Waits for DOMContentLoaded only and returns early if execution pauses at a breakpoint. Does not clear cookies, storage, or cache. A new document invalidates previous scriptIds. URL and XHR breakpoints are restored when possible.

**Result fields** · `readOnlyHint=false`

`pages`, `pagination`, `selectedFrame`?, `frameSelectionInvalidated`?, `navigationStatus`, `paused`

**Parameters:**

- **referer** (string) _(optional)_: Optional Referer header value for type="url". Invalid for back, forward, or reload.
- **timeout** (integer) _(optional)_: Maximum wait time in milliseconds. If set to 0, the default timeout will be used.
- **type** (enum: "url", "back", "forward", "reload") _(optional)_: Navigation action: url, back, forward, or reload. Defaults to "url" when url is provided.
- **url** (string) _(optional)_: Target URL. Required for type="url"; invalid for back, forward, or reload.

---

### `new_page`

**Description:** Opens a URL and selects it for MCP. Reuses a blank tab if present, except in --background mode where only the MCP startup tab can be reused. Waits for DOMContentLoaded only; preserves cookies, storage, and cache.

**Result fields** · `readOnlyHint=false`

`pages`, `pagination`, `selectedFrame`?, `frameSelectionInvalidated`?

**Parameters:**

- **referer** (string) _(optional)_: Optional Referer header value sent with the navigation request. Omit to send no spoofed Referer.
- **timeout** (integer) _(optional)_: Maximum wait time in milliseconds. If set to 0, the default timeout will be used.
- **url** (string) **(required)**: Absolute URL to load.

---

### `press_key`

**Description:** Dispatches one real CDP keyboard press (isTrusted=true), such as Enter, Escape, Tab, or Control+A. When selector is provided, verifies and focuses that single visible element in the selected frame first; when omitted, dispatches to the currently focused element on the selected page. index is invalid without selector.

**Result fields** · `readOnlyHint=false`

`action`, `key`, `selector`?, `index`?, `matchedCount`?, `element`?, `paused`?

**Parameters:**

- **index** (integer) _(optional)_: Zero-based match index for selector. Invalid unless selector is provided.
- **key** (string) **(required)**: Key or shortcut chord (e.g. "Enter", "Escape", "Tab", "Backspace", "ArrowDown", "Control+A").
- **selector** (string) _(optional)_: Optional CSS selector in the selected frame to verify and focus before pressing key (pierces open/closed shadow roots when starting inside the shadow tree, without host ancestors).
- **timeout** (integer) _(optional)_: Maximum wait time in milliseconds. If set to 0, the default timeout will be used.

---

### `select_page`

**Description:** Selects an open browser page by snapshot index from [`list_pages`](#list_pages) as the active target for subsequent tools. Does not navigate or open tabs.

**Result fields** · `readOnlyHint=false`

`pages`, `pagination`, `selectedFrame`?, `frameSelectionInvalidated`?

**Parameters:**

- **activate** (boolean) _(optional)_: Bring the tab and its window to the foreground. Defaults to false with --background, true otherwise. In background mode, request true only for an explicit user handoff.
- **pageIdx** (integer) **(required)**: Zero-based page index from [`list_pages`](#list_pages). Indices may shift when pages open or close.

---

## Browser state

### `clear_site_data`

**Description:** Irreversibly clears cookies (including HttpOnly/Secure) affecting the selected page HTTP(S) frames, origin storage for those frame origins, and each frame sessionStorage. Requires an http(s) page and non-paused execution. Does not reload the page; preserves the global browser HTTP cache unless clearBrowserCache=true.

**Result fields** · `readOnlyHint=false`

`origin`, `url`, `cookieScopesCleared`, `cookieScopesFailed`, `browserCacheCleared`, `storageOriginsCleared`, `storageOriginsFailed`, `sessionStorageFramesCleared`, `sessionStorageFramesFailed`, `warnings`

**Parameters:**

- **clearBrowserCache** (boolean) _(optional)_: Also clear the global browser-wide HTTP cache across all origins and pages (default: false).

---

### `emulate_device`

**Description:** Applies browser-level CDP device/mobile emulation (viewport metrics, DPR, touch, HTTP User-Agent, optional locale/timezone) to the selected page without JS injection or Debugger activation, or clears all overrides with reset=true. reset=true is mutually exclusive with all override parameters. Takes effect for subsequent requests/reloads.

**Result fields** · `readOnlyHint=false`

`active`, `preset`?, `width`?, `height`?, `deviceScaleFactor`?, `mobile`?, `hasTouch`?, `userAgent`?, `locale`?, `timezoneId`?

**Parameters:**

- **deviceScaleFactor** (number) _(optional)_: Device pixel ratio (default: 2 when width+height are set without preset). Requires width+height or preset.
- **hasTouch** (boolean) _(optional)_: Enable or disable touch emulation.
- **height** (integer) _(optional)_: Viewport height in CSS pixels. Must be paired with width.
- **locale** (string) _(optional)_: Optional BCP-47 locale override (e.g. "zh-CN", "en-US").
- **mobile** (boolean) _(optional)_: Emulate mobile meta viewport semantics (default: true when width+height are set without preset). Requires width+height or preset.
- **preset** (enum: "iphone", "android", "tablet") _(optional)_: Built-in mobile profile ("iphone", "android", or "tablet"). Individual parameters below override fields from the preset.
- **reset** (boolean) _(optional)_: Set true to clear all device, touch, UA, locale, and timezone overrides on the selected page. Mutually exclusive with all other parameters.
- **timezoneId** (string) _(optional)_: Optional IANA timezone override (e.g. "Asia/Shanghai", "UTC").
- **userAgent** (string) _(optional)_: HTTP User-Agent and navigator.userAgent override applied at the CDP Emulation layer.
- **width** (integer) _(optional)_: Viewport width in CSS pixels. Must be paired with height.

---

### `list_cookies`

**Description:** Lists effective browser cookies matching the selected page and its HTTP(S) frames, including HttpOnly, Secure, SameSite, expiry, and partitioned cookies not visible via document.cookie. Read-only. Requires an http(s) selected page.

**Result fields** · `readOnlyHint=true`

`url`, `cookies`, `pagination`

**Parameters:**

- **domain** (string) _(optional)_: Optional case-insensitive substring matched against cookie domain.
- **name** (string) _(optional)_: Optional exact cookie name filter.
- **pageIdx** (integer) _(optional)_: Page number (0-based). Defaults to 0.
- **pageSize** (integer) _(optional)_: Maximum items per page. Defaults to 20.

---

## Network

### `clear_network_requests`

**Description:** Irreversibly discards the in-memory HTTP(S) request queue, cached response bodies, and initiator maps for the selected page. Does not alter cookies, HTTP cache, site storage, or WebSocket capture. Previously issued reqids are never reused.

**Result fields** · `readOnlyHint=false`

`requestCount`, `reclaimedBytes`

**Parameters:** None

---

### `get_network_request`

**Description:** Returns bounded inline details (timing, headers, Set-Cookie previews, request/response body previews, redirect chain, failure status) for one retained HTTP(S) request by reqid. Read-only. Inline headers and bodies are truncated at 4096 bytes and sensitive headers may be redacted; pending requests omit response data.

**Result fields** · `readOnlyHint=true`

`request`

**Parameters:**

- **reqid** (integer) **(required)**: Stable positive request ID from [`list_network_requests`](#list_network_requests).

---

### `get_websocket_messages`

**Description:** Reads retained bidirectional frames or payload-pattern groups for one WebSocket connection by wsid. Read-only. Capture is lazy and non-retroactive; retained frames are evicted under count/byte budgets and keep monotonic stable frame indices. Inline payloads are bounded to 10,000 characters.

**Result fields** · `readOnlyHint=true`

`frames`?, `frame`?, `groups`?, `frameIndices`?, `wsid`, `url`?, `version`?, `groupId`?, `totalFrames`?, `sentCount`?, `receivedCount`?, `pagination`?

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

**Result fields** · `readOnlyHint=true`

`requests`?, `cookieFlow`?, `pagination`

**Parameters:**

- **cookieName** (string) _(optional)_: Exact cookie name matched against response Set-Cookie headers (oldest-first). Does not match outbound Cookie request headers.
- **methods** (array of "GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS") _(optional)_: Uppercase HTTP methods to match (OR-ed). Distinct from resourceTypes.
- **pageIdx** (integer) _(optional)_: Page number (0-based). Defaults to 0.
- **pageSize** (integer) _(optional)_: Maximum items per page. Defaults to 20.
- **resourceTypes** (array of "document", "stylesheet", "image", "media", "font", "script", "texttrack", "xhr", "fetch", "prefetch", "eventsource", "websocket", "manifest", "signedexchange", "ping", "cspviolationreport", "preflight", "other") _(optional)_: Resource categories to match (OR-ed). Distinct from methods.
- **urlFilter** (string) _(optional)_: Case-insensitive substring matched against request URLs.

---

### `list_websocket_connections`

**Description:** Lists captured WebSocket connections for the selected page with stable wsids, status, and frame counts. Read-only. WebSocket capture starts lazily on first WebSocket tool use and is not retroactive.

**Result fields** · `readOnlyHint=true`

`connections`, `pagination`, `captureJustStarted`?, `totalUnfiltered`?

**Parameters:**

- **includePreservedConnections** (boolean) _(optional)_: Include WebSocket connections preserved from up to the last three navigations (default: false).
- **pageIdx** (integer) _(optional)_: Zero-based page index (default: 0).
- **pageSize** (integer) _(optional)_: Maximum connections per page (default: 10).
- **urlFilter** (string) _(optional)_: Case-insensitive substring matched against WebSocket URLs.

---

### `save_network_request`

**Description:** Exports exact, unredacted, non-truncated data for one retained HTTP(S) request to a local file. Subject to --allowedRoots when configured. Fails with PRECONDITION_FAILED if response-side data is requested while the request is still pending.

**Result fields** · `readOnlyHint=false`

`reqid`, `export`

**Parameters:**

- **confirmOverwrite** (boolean) _(optional)_: Must be true to overwrite an existing filePath. New files do not require confirmation.
- **filePath** (string) **(required)**: Destination path, absolute or relative to the server working directory. Subject to --allowedRoots.
- **part** (enum: "all", "responseHeaders", "responseBody", "requestBody", "queryParams") _(optional)_: Data slice to write: "all" (JSON bundle), "responseHeaders" (full headers + repeated Set-Cookie), "responseBody" (raw bytes), "requestBody" (raw bytes), or "queryParams" (parsed JSON). Defaults to "all".
- **reqid** (integer) **(required)**: Stable positive request ID from [`list_network_requests`](#list_network_requests).

---

### `set_blocked_urls`

**Description:** Replaces the CDP Network.setBlockedURLs wildcard pattern list on the selected page (e.g. ["*anti-debug*", "*analytics*"]). Pass an empty array [] to clear all blocked URLs. Affects future requests on the selected page only.

**Result fields** · `readOnlyHint=false`

`urls`, `count`

**Parameters:**

- **urls** (array) **(required)**: Complete list of CDP URL wildcard patterns to block on the selected page. Replaces any prior list; pass [] to unblock all.

---

## Debugging

### `evaluate_script`

**Description:** Evaluates a JavaScript function in the selected frame (isolated world by default, or page main world with mainWorld=true) without forcing Debugger activation, or in a paused call frame by frameIndex while execution is paused. Returns early with {resultType: "paused", paused: true} (without writing outputFile) if running execution hits a debugger breakpoint. Inline JSON results truncate at 8192 characters and binary ArrayBuffer/typed-array results require outputFile; localFilePath passes one host file (<=10 MiB running, <=512 KiB paused) as {localFile: {path, name, size, base64, text?}}. File I/O enforces --allowedRoots.

**Result fields** · `readOnlyHint=false`

`resultType`?, `value`?, `filename`?, `byteLength`?, `charLength`?, `truncated`?, `paused`?

**Parameters:**

- **confirmOverwrite** (boolean) _(optional)_: Must be true to overwrite an existing outputFile. Invalid unless outputFile is provided.
- **frameIndex** (integer) _(optional)_: Paused mode only: zero-based call frame index (default: 0 while paused). Invalid while running.
- **function** (string) **(required)**: JavaScript function declaration invoked by the tool (e.g. `() => document.title` or `async ({localFile}) => ...`). Must return JSON-serializable data or ArrayBuffer/typed array (requires outputFile).
- **localFilePath** (string) _(optional)_: Absolute path to one host file passed as {localFile} (<=10 MiB running, <=512 KiB paused). Rejects relative paths, ~, file://, globs, and directories; subject to --allowedRoots.
- **mainWorld** (boolean) _(optional)_: Running mode only: false (default) uses isolated world; true uses page main world. Invalid while paused.
- **outputFile** (string) _(optional)_: Local path to write exact JSON text or raw binary bytes instead of bounded inline output. Subject to --allowedRoots.

---

### `list_frames`

**Description:** Lists frames (main frame and iframes) in the currently selected page with snapshot indices, URLs, names, nesting depth, and selection state. Read-only; indices may shift on navigation or frame attachment/detachment.

**Result fields** · `readOnlyHint=true`

`frames`, `pagination`, `frameSelectionInvalidated`?

**Parameters:**

- **pageIdx** (integer) _(optional)_: Page number (0-based). Defaults to 0.
- **pageSize** (integer) _(optional)_: Maximum items per page. Defaults to 20.

---

### `select_frame`

**Description:** Selects a frame within the currently selected page by snapshot index from [`list_frames`](#list_frames) as the target for subsequent frame-aware tools; index 0 restores the main frame. Does not switch browser pages or force Debugger activation.

**Result fields** · `readOnlyHint=false`

`selectedFrame`

**Parameters:**

- **frameIdx** (integer) **(required)**: Zero-based frame index from [`list_frames`](#list_frames); 0 selects the main frame.

---

### `take_screenshot`

**Description:** Captures a PNG or JPEG screenshot of the selected page viewport (or full scrollable document with fullPage=true) and reports CSS viewport dimensions with devicePixelRatio so physical screenshot pixels can be converted to 1x CSS coordinates for [`click_element`](#click_element)(x, y). Attaches images under 2 MB inline; larger captures without filePath are written to a temporary file. Writing to filePath enforces --allowedRoots and requires confirmOverwrite=true for existing files.

**Result fields** · `readOnlyHint=false`

`format`, `fullPage`, `byteLength`, `viewport`?, `filename`?, `attached`?

**Parameters:**

- **confirmOverwrite** (boolean) _(optional)_: Must be true to overwrite an existing filePath. Invalid unless filePath is provided.
- **filePath** (string) _(optional)_: Destination path (absolute or working-directory-relative; subject to --allowedRoots). Omit to attach inline.
- **format** (enum: "png", "jpeg") _(optional)_: Image format (default: "png").
- **fullPage** (boolean) _(optional)_: Capture the entire scrollable document when true; defaults to visible viewport.
- **quality** (number) _(optional)_: JPEG compression quality (0-100). Only valid when format="jpeg".

---

## JS Reverse Engineering

### `add_init_script`

**Description:** Registers a JavaScript snippet via CDP Page.addScriptToEvaluateOnNewDocument to run in the main world before any document scripts on future navigations or reloads of the selected page. Defaults to allFrames=false (main page session only, avoiding cross-origin iframe pollution); set allFrames=true to also inject at document_start into all current and future cross-origin OOPIFs without Fetch/HTML route rewriting. Not retroactive to the currently loaded document.

**Result fields** · `readOnlyHint=false`

`id`, `name`, `allFrames`, `charLength`, `activeCount`

**Parameters:**

- **allFrames** (boolean) _(optional)_: Set true to also inject at document_start into all current and future cross-origin OOPIFs via pure CDP (no HTML/CSP rewriting). Defaults to false (main page session only).
- **name** (string) _(optional)_: Optional label shown in [`list_init_scripts`](#list_init_scripts).
- **source** (string) **(required)**: JavaScript source executed before document scripts on future navigations/reloads of the selected page.

---

### `break_on_dom`

**Description:** Sets a CDP DOMDebugger mutation breakpoint on a single element matching selector in the current debugger document ("subtree-modified", "attribute-modified", or "node-removed"). Fails with CONFLICT on multiple matches unless index is explicit. Bound to the current DOM node and invalidated on navigation (restorable=false).

**Result fields** · `readOnlyHint=false`

`kind`, `breakpointId`, `selector`, `index`, `matchedCount`, `type`, `restorable`

**Parameters:**

- **index** (integer) _(optional)_: Zero-based match index. Required when selector matches more than one element.
- **selector** (string) **(required)**: CSS selector in the current debugger document.
- **type** (enum: "subtree-modified", "attribute-modified", "node-removed") **(required)**: DOM mutation type: "subtree-modified", "attribute-modified", or "node-removed".

---

### `break_on_event`

**Description:** Sets a CDP DOMDebugger event listener breakpoint matching future DOM/Web API events (e.g. "click", "submit", "keydown", "message"). Not retroactive; restored across navigation when possible.

**Result fields** · `readOnlyHint=false`

`kind`, `eventName`, `targetName`, `restorable`

**Parameters:**

- **eventName** (string) **(required)**: Exact DOM/Web API event name (e.g. "click", "submit", "keydown", "input", "message").
- **targetName** (string) _(optional)_: Optional EventTarget interface name filter (e.g. "WebSocket", "XMLHttpRequest", "Window", "\*").

---

### `break_on_xhr`

**Description:** Sets a CDP DOMDebugger XHR/Fetch breakpoint matching future requests whose URL contains the case-sensitive substring url (empty string matches all XHR/Fetch). Not retroactive; restored across navigation when possible.

**Result fields** · `readOnlyHint=false`

`kind`, `urlPattern`

**Parameters:**

- **url** (string) **(required)**: Case-sensitive URL substring matched against future XHR/Fetch requests (empty string matches all).

---

### `get_paused_info`

**Description:** Returns current debugger pause state: {paused: false} while running, or pause reason, hit breakpoints, call stack (1-based line, 0-based column), and bounded non-global scope variables (up to 20 per scope, 200-char value preview) while paused. Read-only; frameIndex and callFrameId expire on [`step`](#step) or resume.

**Result fields** · `readOnlyHint=true`

`paused`, `reason`, `hitBreakpoints`, `callFrames`, `scopes`?

**Parameters:**

- **frameIndex** (integer) _(optional)_: Zero-based call frame index whose scopes are read (default: 0 when includeScopes=true). Invalid when includeScopes=false.
- **includeScopes** (boolean) _(optional)_: Include bounded variables from the selected call frame (default: true). Set false to return only the call stack and pause metadata.
- **maxScopeDepth** (integer) _(optional)_: Scope depth for frameIndex (default: 2 when includeScopes=true): 1=local, 2=+closure, 3+=other non-global scopes. Invalid when includeScopes=false.

---

### `get_request_initiator`

**Description:** Returns the retained CDP initiator and async call stack (1-based line, 0-based column) for one captured HTTP request by reqid. Read-only and non-pausing. Initiator capture starts lazily and is not retroactive; navigations or earlier requests may have no script stack.

**Result fields** · `readOnlyHint=true`

`reqid`, `requestUrl`?, `initiator`

**Parameters:**

- **reqid** (integer) **(required)**: Stable numeric reqid returned by [`list_network_requests`](#list_network_requests) (not a raw CDP request ID).

---

### `get_script_source`

**Description:** Reads bounded source text for one loaded script by url OR scriptId (mutually exclusive) without executing or pausing the page. Inline line/full reads truncate above 4000 characters; offset/length reads an explicit character slice. WASM scripts return byte length metadata only.

**Result fields** · `readOnlyHint=true`

`scriptId`, `sourceType`, `byteLength`?, `startOffset`?, `endOffset`?, `startLine`?, `endLine`?, `totalLines`?, `totalChars`?, `lineOffset`?, `source`?, `truncated`?

**Parameters:**

- **endLine** (integer) _(optional)_: Inclusive 1-based end line (>= startLine). Mutually exclusive with offset/length.
- **length** (integer) _(optional)_: Maximum characters to return from offset (default: 1000). Invalid unless offset is provided.
- **offset** (integer) _(optional)_: Zero-based character offset into the original source. Mutually exclusive with startLine/endLine.
- **scriptId** (string) _(optional)_: Context-scoped script ID (invalidated on navigation/target change). Mutually exclusive with url.
- **startLine** (integer) _(optional)_: Inclusive 1-based start line. Mutually exclusive with offset/length.
- **url** (string) _(optional)_: Script URL (exact match tried before substring match). Mutually exclusive with scriptId.

---

### `list_breakpoints`

**Description:** Lists active code, XHR/Fetch, event listener, and DOM breakpoints plus current pauseOnExceptions state managed by this MCP session (1-based line, 0-based column). Read-only. URL, XHR, event, and exception settings are restored across navigation when possible; scriptId-only and DOM breakpoints are not.

**Result fields** · `readOnlyHint=true`

`pauseOnExceptions`, `breakpoints`, `pagination`

**Parameters:**

- **pageIdx** (integer) _(optional)_: Page number (0-based). Defaults to 0.
- **pageSize** (integer) _(optional)_: Maximum items per page. Defaults to 20.

---

### `list_init_scripts`

**Description:** Lists MCP-registered pre-load init scripts currently active on the selected page. Read-only.

**Result fields** · `readOnlyHint=true`

`scripts`, `pagination`

**Parameters:**

- **pageIdx** (integer) _(optional)_: Page number (0-based). Defaults to 0.
- **pageSize** (integer) _(optional)_: Maximum items per page. Defaults to 20.

---

### `list_scripts`

**Description:** Lists JavaScript scripts currently loaded in the selected debugger context (external, inline, and eval). Read-only. Returned scriptIds expire on navigation or debugger target change.

**Result fields** · `readOnlyHint=true`

`scripts`?, `pagination`?

**Parameters:**

- **filter** (string) _(optional)_: Case-insensitive URL substring filter. Matches external script URLs only; excludes unnamed inline/eval scripts.
- **pageIdx** (integer) _(optional)_: Page number (0-based). Defaults to 0.
- **pageSize** (integer) _(optional)_: Maximum items per page. Defaults to 20.

---

### `pause_or_resume`

**Description:** Explicitly requests a pause (while running) or resumes execution (while paused); fails with CONFLICT if already in the target state. Resuming invalidates current callFrameIds and frame indices.

**Result fields** · `readOnlyHint=false`

`action`, `state`

**Parameters:**

- **action** (enum: "pause", "resume") **(required)**: "pause" while running, or "resume" while paused.

---

### `remove_breakpoint`

**Description:** Removes one code breakpoint (action="remove_code" + breakpointId), one XHR breakpoint (action="remove_xhr" + url), one event listener breakpoint (action="remove_event" + eventName [+ targetName]), one DOM breakpoint (action="remove_dom" + breakpointId), or all MCP-managed breakpoints and exception pause state (action="remove_all"). Does not resume paused execution.

**Result fields** · `readOnlyHint=false`

`action`, `removed`

**Parameters:**

- **action** (enum: "remove_code", "remove_xhr", "remove_event", "remove_dom", "remove_all") **(required)**: Removal mode: remove_code (breakpointId), remove_xhr (url), remove_event (eventName + optional targetName), remove_dom (breakpointId), or remove_all.
- **breakpointId** (string) _(optional)_: Code or DOM breakpoint ID from [`set_breakpoint`](#set_breakpoint), [`break_on_dom`](#break_on_dom), or [`list_breakpoints`](#list_breakpoints). Valid only with action="remove_code" or action="remove_dom".
- **eventName** (string) _(optional)_: Exact event name passed to [`break_on_event`](#break_on_event). Valid only with action="remove_event".
- **targetName** (string) _(optional)_: Optional EventTarget interface name passed to [`break_on_event`](#break_on_event). Valid only with action="remove_event".
- **url** (string) _(optional)_: Exact URL substring pattern passed to [`break_on_xhr`](#break_on_xhr) (may be empty string if set with ""). Valid only with action="remove_xhr".

---

### `remove_init_script`

**Description:** Removes one MCP-registered init script by id or all init scripts on the selected page. Does not undo effects already executed in the current document.

**Result fields** · `readOnlyHint=false`

`removedIds`, `remainingCount`

**Parameters:**

- **all** (boolean) _(optional)_: Set true to remove all init scripts registered on the selected page. Mutually exclusive with id.
- **id** (string) _(optional)_: Identifier returned by [`add_init_script`](#add_init_script) or [`list_init_scripts`](#list_init_scripts). Mutually exclusive with all=true.

---

### `save_script_source`

**Description:** Writes one complete JavaScript or WebAssembly script to a local file by url OR scriptId (mutually exclusive). Subject to --allowedRoots and requires confirmOverwrite=true for existing files. With format=true and a JS/TS file extension, Prettier reformats output (formatted line numbers will differ from live debugger locations).

**Result fields** · `readOnlyHint=false`

`scriptId`?, `filename`, `sourceType`?, `byteLength`?, `charLength`?, `formatted`?

**Parameters:**

- **confirmOverwrite** (boolean) _(optional)_: Must be true to overwrite an existing filePath. New files do not require confirmation.
- **filePath** (string) **(required)**: Destination path (absolute or working-directory-relative; subject to --allowedRoots).
- **format** (boolean) _(optional)_: Format JS/TS extensions with Prettier (default: true). Formatted line numbers do not match live page locations.
- **scriptId** (string) _(optional)_: Context-scoped script ID (invalidated on navigation/target change). Mutually exclusive with url.
- **url** (string) _(optional)_: Script URL (exact match tried before substring match). Mutually exclusive with scriptId.

---

### `search_in_sources`

**Description:** Searches loaded external, inline, eval, and minified scripts in the selected debugger context for text or regex without executing or pausing the page. Read-only. Reports one entry per matching line with 1-based lineNumber, 0-based columnNumber and character offset of the first match on that line, centered previews, script search coverage, and context-scoped scriptIds.

**Result fields** · `readOnlyHint=true`

`query`?, `totalMatches`?, `searchedScripts`?, `failedScripts`?, `skippedMinified`?, `matches`?

**Parameters:**

- **caseSensitive** (boolean) _(optional)_: Case-sensitive match when true (default: false).
- **excludeMinified** (boolean) _(optional)_: Skip lines longer than 10,000 characters when true (default: false).
- **isRegex** (boolean) _(optional)_: Treat query as a regular expression when true (default: false).
- **maxLineLength** (integer) _(optional)_: Maximum characters in each matched-line preview (default: 150).
- **maxResults** (integer) _(optional)_: Maximum matches to return (default: 30).
- **query** (string) **(required)**: Literal text to match, or a regular-expression pattern when isRegex=true.
- **urlFilter** (string) _(optional)_: Case-insensitive script-URL substring filter. Excludes unnamed inline/eval scripts.

---

### `set_breakpoint`

**Description:** Sets a code breakpoint in the selected debugger context using exactly one locator mode: (1) url + lineNumber (+ columnNumber) for a restorable URL-backed breakpoint, (2) scriptId + lineNumber (+ columnNumber) for an inline/eval/VM script (does not survive navigation), or (3) text (+ optional urlFilter, occurrence) matched case-sensitively in loaded scripts. Lines are 1-based; columns are 0-based.

**Result fields** · `readOnlyHint=false`

`breakpointId`, `url`, `scriptId`, `lineNumber`, `columnNumber`, `condition`, `restorable`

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

### `set_pause_on_exceptions`

**Description:** Configures V8 Debugger.setPauseOnExceptions on the selected debugger context: "none" (disabled), "uncaught" (uncaught exceptions only), or "all" (both caught and uncaught). Restored across navigation when possible.

**Result fields** · `readOnlyHint=false`

`state`

**Parameters:**

- **state** (enum: "none", "uncaught", "all") **(required)**: Exception pause mode: "none", "uncaught", or "all" (includes caught exceptions).

---

### `step`

**Description:** Advances paused JavaScript execution by one debugger [`step`](#step) (over, into, or out) and returns the new top call frame (1-based line, 0-based column), argument preview, and 200-char source snippet. Fails with PRECONDITION_FAILED if not paused; invalidates prior callFrameIds.

**Result fields** · `readOnlyHint=false`

`direction`, `callFrame`, `totalFrames`, `args`?, `snippet`?

**Parameters:**

- **direction** (enum: "over", "into", "out") **(required)**: "over" (next statement), "into" (enter call), or "out" (return from current function).

---

## CLI Configuration

- **`--background`**
  Start headed Chrome minimized. Open tabs and select MCP targets in the background. With --browserUrl, keep the existing window state. Incompatible with --cloak.
  - **Type:** boolean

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
