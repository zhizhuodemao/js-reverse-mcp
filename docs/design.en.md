# Design Philosophy & Architecture

English | [中文](design.md)

This document captures the core design principles, tool boundaries, and runtime architecture of `js-reverse-mcp`. Every bug fix, refactor, and new capability is evaluated against these rules.

## 1. Goal

`js-reverse-mcp` is neither a raw 1:1 wrapper around Chrome DevTools Protocol nor a headless scraping framework. Its goal is to give AI agents a **compact, orthogonal, boundary-honest set of browser reverse-engineering primitives** covering navigation, verified interaction, HTTP/WebSocket capture, cookies/site state, source inspection, breakpoints, pre-load init scripts, runtime evaluation, and controlled local file I/O.

## 2. Highest Design Principle (AI-Native Rubric)

> **Every tool, every parameter, and every returned field must explain what judgment it helps the AI make, what mistake it prevents, or which unnecessary tool call it eliminates.**

Four concrete rules follow directly from this principle:

1. **Declare boundaries, never teach strategy (Mechanism vs. Policy)**
   - Tools provide mechanisms and hard contracts; reverse-engineering playbooks belong in skills or prompts, not tool schemas.
   - Tool descriptions and runtime outputs contain no `Tip:` / `Next step:` / step-by-step tutorials—only implementation-private facts and constraints (non-retroactive capture, eviction, ID expiration, truncation limits, visibility gaps, side effects).
2. **Methods are constraints (Zero silent ignores)**
   - Mutually exclusive or state-invalid parameters (e.g., `frameIndex` while running, `mainWorld` while paused, `quality` with `format="png"`, `url` with `type="reload"`) fail explicitly with `INVALID_ARGUMENT` or `PRECONDITION_FAILED`.
   - **Real boundaries vs. confirmation theater**: self-signed `confirm=true` flags are removed in favor of MCP host `annotations` (`readOnlyHint`, `destructiveHint`, `openWorldHint`); `confirmOverwrite` is retained on file writes because target-file existence is unknown external state and preventing accidental overwrites avoids real data loss.
3. **Maximize orthogonality (Split retained snapshots; keep transient execution atomic)**
   - Retained snapshots (pages, frames, network requests, WebSockets, script sources) are split into orthogonal list / detail / export primitives so read-only tools stay purely `readOnlyHint: true` with zero dead parameters.
   - Non-idempotent live operations (`evaluate_script`, `take_screenshot`) keep file-sink options inline because re-running them could observe a different page state.
4. **Honest evidence & single source of truth**
   - Text output and `structuredContent.data` are rendered from the same typed domain result.
   - `get_paused_info` returns `{paused: false}` cleanly while running instead of throwing; pending HTTP requests distinguish "waiting for response" from "debugger paused"; every tool declares an explicit `outputSchema`.

## 3. System Layers

```text
MCP Client
  │
  ▼
src/main.ts                 CLI parsing, MCP server wiring, graceful shutdown
  │
  ▼
src/executeTool.ts          Single execution pipeline: Mutex -> URL guard -> lazy capabilities -> handler -> error normalization
  │
  ├── src/tools/registry.ts Explicit tool manifest (32 orthogonal tools)
  ├── src/tools/*.ts        Parameter validation, orchestration, response assembly
  ├── src/domains/*         Pure queries, codecs, traffic analysis, and renderers (transport-free)
  └── src/McpResponse.ts    Pure response envelope (text / image / structuredContent)
  │
  ▼
src/McpContext.ts           Session facade: pages/frames, lazy CDP domains, collectors, debugger, init scripts, file I/O
  ├── PageCollector / WebSocketCollector / DebuggerContext
  └── CdpSessionProvider / ToolCallRunner / ToolError / LocalFileAccess
```

## 4. Runtime Hard Boundaries

| Dimension                   | Contract                                                                                                                                                                                              |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Scoping**                 | Network, WebSocket, cookies, and init scripts are scoped to the **selected page**; frames, clicks, evaluation, scripts, and breakpoints target the **selected frame / debugger context**.             |
| **Lazy CDP & stealth**      | Navigation, frame listing/selection, cookie listing, and normal `evaluate_script` **never enable `Debugger.enable`**; CDP domains activate only when a tool declares `capabilities`.                  |
| **Non-retroactive capture** | HTTP, initiator, and WebSocket capture cannot recover earlier events; HTTP requests live in a 5000-entry FIFO queue and `reqid` values are never reused.                                              |
| **Ephemeral IDs**           | `scriptId` expires on navigation or debugger target change; `callFrameId` and `frameIndex` expire on step or resume; `pageIdx` and `frameIdx` shift when pages or frames change.                      |
| **Coordinates & bounds**    | **1-based lines, 0-based columns** everywhere. Inline limits: 4096B network headers/bodies, 4000 chars script source, 8192 chars eval JSON, 10000 chars WebSocket payload, 2MB screenshot attachment. |
| **Visibility & filesystem** | `document.cookie` cannot observe `HttpOnly` cookies (`list_cookies` and `list_network_requests(cookieName)` fill the gap); local file I/O enforces `--allowedRoots` and rejects symlink escapes.      |

## Further Reading

- Full tool contracts (auto-generated): [tool-reference.md](tool-reference.md)
- Anti-detection layers & boundaries: [anti-detection-work.en.md](anti-detection-work.en.md)
- `--cloak` guide: [cloak.en.md](cloak.en.md)
- Connecting via `--browserUrl`: [cdp-endpoint.en.md](cdp-endpoint.en.md)
