# JS Reverse MCP

English | [中文](README.md)

An AI-first / AI-native JavaScript reverse engineering MCP server that lets coding assistants (Claude, Cursor, Copilot) debug, locate, save, and replay JavaScript behavior in real web pages like an analyst.

It does not simply expose raw Chrome DevTools APIs to the model. It reorganizes scripts, breakpoints, network traffic, WebSocket data, browser state, and local file I/O into tools shaped for continuous AI Agent reasoning and action. Anti-detection is one supporting capability: protocol-layer stealth comes from a dedicated [Patchright fork](https://github.com/zhizhuodemao/patchright-mcp) rebuilt and maintained for this MCP, plus optional [CloakBrowser](https://github.com/CloakHQ/CloakBrowser) source-level fingerprint mode for strong anti-bot sites.

## ☁️ Sponsored by IPWO

<p align="center">
  <a href="https://www.ipwo.net/?ref=githubmcp">
    <img src="images/ipwo-residential-proxy.png" alt="IPWO residential proxies: stable connections, global nodes, and multi-protocol support" width="100%">
  </a>
</p>

IPWO residential proxies offer flexible proxy configuration, letting developers choose the network environment that fits each task: web access, request testing, localized-content analysis, and automated workflows.

For projects involving JavaScript reverse engineering, browser debugging, and web-network analysis, residential proxies can complement your network setup and make regional access and testing more flexible.

👉 [Free trial](https://www.ipwo.net/?ref=githubmcp). Use code `0204` for 10% off.

## ☁️ Sponsored by Infistar.cc

<p align="center">
  <a href="https://www.infistar.cc/register?aff=JJXMRC86&amp;ref_source=link">
    <img src="images/infistar-model-api.png" alt="Infistar.cc: a global all-in-one model API platform" width="100%">
  </a>
</p>

**js-reverse-mcp × Infistar.cc｜Model APIs for reliable AI-assisted debugging**

Thanks to Infistar.cc for sponsoring js-reverse-mcp and providing model-service support.

- ⚡ **Reliable complex debugging**: Enterprise-grade high-concurrency channels and multi-node redundancy help reduce rate limits, 429 responses, and long-task disconnections.
- 🧠 **One API key for mainstream models**: Connect ChatGPT, Claude, Gemini, Kimi, GLM, and DeepSeek to AI coding tools such as Claude Code, Codex, and Cursor.
- 🔎 **Authorized debugging and security research**: Supports script search, breakpoint analysis, network-request tracing, call-stack inspection, and code-logic understanding.
- 📦 **Project-user offer**: Register through the [dedicated link](https://www.infistar.cc/register?aff=JJXMRC86&ref_source=link), make your first call, and receive either a US$5-equivalent trial credit or an exclusive first-top-up offer.

Positioning: Claude Code / Codex model API configuration support.

## Design Philosophy & Goal (AI-Native)

> **Highest Design Principle**: Every tool, every parameter, and every returned field must explain **what judgment it helps the AI make**, **what mistake it prevents**, or **which unnecessary tool call it eliminates**.

`js-reverse-mcp` is neither a 1:1 Chrome DevTools Protocol wrapper nor a headless scraping framework. It provides an **orthogonal, strictly constrained, boundary-honest set of browser reverse-engineering primitives** for AI agents:

- **Declare boundaries, never teach strategy**: Tool schemas and outputs state hard facts and limits (scope, non-retroactive capture, FIFO eviction, ID expiration, truncation limits, visibility gaps) without workflow lectures or `Tip:`/`Next step:` noise; strategy belongs in skills or prompts.
- **Methods are constraints, zero silent ignores**: Mutually exclusive or state-invalid parameters fail explicitly with `INVALID_ARGUMENT` / `PRECONDITION_FAILED`. Self-signed `confirm` flags are replaced by MCP host `annotations`, while `confirmOverwrite` stays as a real boundary against overwriting existing files.
- **Orthogonal primitives & single source of truth**: Retained snapshots (pages, frames, network, WebSocket, scripts) split cleanly into list / detail / export primitives so read-only tools stay purely `readOnlyHint: true`. Text and `structuredContent` render from the same domain snapshot, and every tool declares an `outputSchema`.
- **Complete reverse-engineering primitives**: URL / `scriptId` (inline & eval) / text breakpoints, per-page pre-load main-world injection (`add_init_script`), full `HttpOnly`-aware cookie snapshots (`list_cookies`) plus `Set-Cookie` provenance, and local-file export/input round-trips.

See **[docs/design.en.md](docs/design.en.md)** for the full architecture and runtime boundaries, and **[docs/tool-reference.md](docs/tool-reference.md)** for auto-generated tool contracts.

## Dedicated Patchright Fork

This server depends on [`@zhizhuodemao/patchright`](https://www.npmjs.com/package/@zhizhuodemao/patchright), a dedicated Patchright fork maintained for this MCP to suppress protocol-level automation signals without page-level JS injection. For stronger anti-bot sites, `--cloak` enables [CloakBrowser](https://github.com/CloakHQ/CloakBrowser) source-level fingerprint patches. Public docs describe design boundaries without claiming absolute undetectability.

## Requirements

- [Node.js](https://nodejs.org/) v20.19 or later
- [Chrome](https://www.google.com/chrome/) stable

## Quick Start (npx)

No installation required. Add to your MCP client configuration:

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

If you do not have a model API yet, or need to configure a custom API endpoint, see the [Claude Code / Codex third-party model API setup guide](docs/model-api-setup.md).

### Codex

```bash
codex mcp add js-reverse -- npx js-reverse-mcp
```

If you do not have a model API yet, or need to configure a custom API endpoint, see the [Claude Code / Codex third-party model API setup guide](docs/model-api-setup.md).

### Cursor

Go to `Cursor Settings` -> `MCP` -> `New MCP Server`, and use the configuration above.

### VS Code Copilot

```bash
code --add-mcp '{"name":"js-reverse","command":"npx","args":["js-reverse-mcp"]}'
```

## Local Installation (Alternative)

```bash
git clone https://github.com/zhizhuodemao/js-reverse-mcp.git
cd js-reverse-mcp
npm install
npm run build
```

Then use local path in your MCP configuration:

```json
{
  "mcpServers": {
    "js-reverse": {
      "command": "node",
      "args": ["/path/to/js-reverse-mcp/build/src/index.js"]
    }
  }
}
```

## Anti-Detection (Supporting Capability)

The MCP wrapper performs **zero implicit JS stealth injection**; anti-detection lives in two orthogonal layers (see [docs/anti-detection-work.en.md](docs/anti-detection-work.en.md) and [docs/cloak.en.md](docs/cloak.en.md)):

| Layer                                 | Default mode                                                                                                                                                                                             | `--cloak` mode                                                                                                                                 |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Protocol layer** (CDP)              | Dedicated Patchright fork: skips `Runtime.enable`/`Console.enable`, evaluates in isolated worlds, strips automation launch flags, and continuously addresses known shared implementation characteristics | Same                                                                                                                                           |
| **Source layer** (C++ binary patches) | None — uses system Google Chrome as-is                                                                                                                                                                   | CloakBrowser binary with platform-specific source patches for `navigator.webdriver`, canvas, WebGL, audio, GPU, fonts, screen, WebRTC, and TLS |
| **Profile directory**                 | `~/.cache/chrome-devtools-mcp/chrome-profile` (persistent login)                                                                                                                                         | `~/.cache/chrome-devtools-mcp/cloak-profile` (physically isolated from the default)                                                            |
| **Browser used**                      | Your installed Google Chrome (with Web Store, extensions, sync)                                                                                                                                          | Custom Chromium build (no Google services, no Web Store)                                                                                       |

Other navigation-level safeguards (both modes):

- **Silent CDP navigation** — page-load tools, frame listing/selection, and ordinary `evaluate_script` calls never activate `Debugger.enable`; request collection stays Playwright-level until a tool explicitly needs CDP
- **Explicit referer** — `new_page` and `navigate_page` do not inject a hidden referer; pass `referer` explicitly when needed
- **Real OS viewport** — Playwright's fake 1280×720 viewport is disabled; the browser shows your real screen size

When to enable `--cloak`: only for sites that block you on fingerprint despite all of the above. See [docs/cloak.en.md](docs/cloak.en.md) for the full guide and tradeoffs.

## Tools (39)

### Page & Navigation

| Tool              | Description                                                                 |
| ----------------- | --------------------------------------------------------------------------- |
| `list_pages`      | List open browser pages with snapshot indices (read-only)                   |
| `select_page`     | Select an open page by index as the target for subsequent tools             |
| `new_page`        | Open a URL in a new page (or reusable `about:blank`) and select it          |
| `navigate_page`   | Navigate, go back, forward, or reload the selected page                     |
| `list_frames`     | List frames (main frame and iframes) with snapshot indices (read-only)      |
| `select_frame`    | Select a frame by index within the selected page                            |
| `click_element`   | Strictly resolve and dispatch a real CDP click on one visible element       |
| `fill_element`    | Strictly resolve and dispatch real CDP text input on one editable element   |
| `press_key`       | Dispatch a real CDP key press on the active or one verified visible element |
| `take_screenshot` | Capture a viewport or full-page screenshot (inline attachment or file)      |

### Script Analysis

| Tool                 | Description                                                                 |
| -------------------- | --------------------------------------------------------------------------- |
| `list_scripts`       | List JavaScript scripts loaded in the selected debugger context (read-only) |
| `get_script_source`  | Read bounded source by line range or character offset (read-only)           |
| `save_script_source` | Save full JavaScript or WASM source to a local file                         |
| `search_in_sources`  | Search strings or regex across loaded scripts (read-only)                   |

### Breakpoints, Init Scripts & Execution Control

| Tool                      | Description                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------ |
| `set_breakpoint`          | Set a breakpoint by URL coords, `scriptId` coords (inline/eval), or text                   |
| `break_on_xhr`            | Set an XHR/Fetch breakpoint by URL substring                                               |
| `break_on_event`          | Set an event listener breakpoint by event name (e.g. `click`, `submit`, `message`)         |
| `break_on_dom`            | Set a DOM mutation breakpoint (`subtree-modified` / `attribute-modified` / `node-removed`) |
| `set_pause_on_exceptions` | Configure V8 exception pausing (`none` / `uncaught` / `all`)                               |
| `remove_breakpoint`       | Remove one code/XHR/event/DOM breakpoint or clear all breakpoints                          |
| `list_breakpoints`        | List active code/XHR/event/DOM breakpoints and exception pause state (read-only)           |
| `add_init_script`         | Register a main-world pre-load script for future navigations of the selected page          |
| `list_init_scripts`       | List active pre-load init scripts on the selected page (read-only)                         |
| `remove_init_script`      | Remove one init script by ID or all on the selected page                                   |
| `get_paused_info`         | Read pause state (`paused: false` while running), call stack, and scopes (read-only)       |
| `pause_or_resume`         | Explicitly pause or resume execution                                                       |
| `step`                    | Step `over`, `into`, or `out` and return frame location, args, and snippet                 |

### Network & WebSocket

| Tool                         | Description                                                                             |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| `list_network_requests`      | Filter captured HTTP(S) requests or trace `Set-Cookie` by `cookieName` (read-only)      |
| `get_network_request`        | Read bounded inline details for one `reqid` (read-only)                                 |
| `save_network_request`       | Export exact unredacted headers/body/query data for one `reqid` to a local file         |
| `clear_network_requests`     | Clear the selected page's in-memory request queue, body cache, and initiator map        |
| `set_blocked_urls`           | Replace the CDP blocked URL wildcard pattern list on the selected page (`[]` clears)    |
| `get_request_initiator`      | Get the JavaScript call stack that initiated one `reqid` (read-only)                    |
| `list_websocket_connections` | List captured WebSocket connections for the selected page (read-only)                   |
| `get_websocket_messages`     | Read retained frames, single-frame detail, or pattern groups for one `wsid` (read-only) |

### Browser State

| Tool              | Description                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------- |
| `list_cookies`    | List effective cookies for the selected page's HTTP(S) frames including `HttpOnly`/`Secure` (read-only) |
| `clear_site_data` | Clear current-site cookies, origin storage, and sessionStorage; optionally clear the global HTTP cache  |
| `emulate_device`  | Browser-level mobile/device emulation (viewport, DPR, touch, HTTP UA, locale, timezone; `reset=true`)   |

### Runtime Evaluation

| Tool              | Description                                                                                               |
| ----------------- | --------------------------------------------------------------------------------------------------------- |
| `evaluate_script` | Evaluate JavaScript in running (isolated/main world) or paused call-frame context, with file export/input |

## Configuration Options

The CLI stays intentionally small and every flag is optional. Default behavior is what you want 99% of the time. When local files are involved, use `--allowedRoots` to restrict which directories the Agent may read and write.

| Option             | Description                                                                                                                                                                                                                                                                                           | Default |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `--cloak`          | Use CloakBrowser stealth-patched Chromium instead of system Chrome. Enables its platform-specific source-level fingerprint patches. Binary auto-downloads (~200MB) on first use. Identity is persisted per profile. See [docs/cloak.en.md](docs/cloak.en.md).                                         | `false` |
| `--isolated`       | Use a temporary user data directory (cookies/localStorage not persisted, auto-cleaned on close)                                                                                                                                                                                                       | `false` |
| `--browserUrl, -u` | Connect to a running Chrome instance via CDP HTTP endpoint (e.g. `http://127.0.0.1:9222`). The MCP probes it to find the WebSocket debugger URL. See [docs/cdp-endpoint.en.md](docs/cdp-endpoint.en.md) for how to obtain this endpoint from local Chrome, AdsPower, BitBrowser, etc.                 | –       |
| `--logFile`        | Write MCP diagnostics to a `0600` regular file. Use only `DEBUG=mcp:*` for verbose logs; never `DEBUG=*`, because browser protocol logs may expose page data, cookies, scripts, and credentials.                                                                                                      | –       |
| `--allowedRoots`   | Repeatable list of local directories the Agent may read or write. Real paths are pinned and symlink escapes are rejected. While enabled, `file:`, `view-source:file:`, and `filesystem:file:` browser pages are disabled. If omitted, local-file access is unrestricted and startup prints a warning. | –       |

### Example Configurations

**Default — system Chrome with persistent login** (recommended for most debugging):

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

**`--cloak` — strong anti-bot sites** (Cloudflare Turnstile / FingerprintJS / DataDome):

> **Strongly recommended: pre-download the binary first** (one-time, ~30–60 seconds). Without this, the first `--cloak` MCP launch silently downloads ~200MB and looks like the server is hanging:
>
> ```bash
> npx cloakbrowser install
> ```
>
> The `cloakbrowser` package is already pulled in via `optionalDependencies`; this command just triggers its built-in binary download with a visible progress bar.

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

**Both at once** — separate MCP instances with isolated profiles, pick the right one for the target site:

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

**`--isolated` — clean profile every run** (no cookies/localStorage persisted):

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

### Connect to a Running Chrome / Third-Party Fingerprint Browser

`--browserUrl` accepts **CDP endpoints only** (an HTTP endpoint that responds to `/json/version`), not vendor-private Local APIs. For how to obtain the CDP port from local Chrome, AdsPower, BitBrowser, etc., see the dedicated guide:

📖 **[docs/cdp-endpoint.en.md — How to get the CDP debug endpoint](docs/cdp-endpoint.en.md)**

Shortest path (local Chrome):

```bash
# Close all existing Chrome windows first, then:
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

Fingerprint browsers (AdsPower, BitBrowser, etc.) hand out a **randomly assigned CDP port every launch** — you must call the vendor's Local API to start a profile and extract the port from the response. Full walkthrough and sample launcher scripts in the doc above.

## Troubleshooting

### Blocked by anti-bot systems

If a site blocks you (e.g. Zhihu returning error 40362, Cloudflare challenge looping):

1. **Try `--isolated` first** — wipes any contaminated state from previous runs:
   ```json
   "args": ["js-reverse-mcp", "--isolated"]
   ```
2. **If that doesn't help, enable `--cloak`** — enables its platform-specific source-level fingerprint patches:
   ```json
   "args": ["js-reverse-mcp", "--cloak"]
   ```
3. **Manually clear the persistent profile** (last resort, deletes your saved logins):
   ```bash
   rm -rf ~/.cache/chrome-devtools-mcp/chrome-profile
   ```

See [docs/cloak.en.md](docs/cloak.en.md) for when `--cloak` is the right call (and when it isn't).

## Agent routing evaluation (maintainers)

`npm run eval:routing:validate` checks the actual MCP `tools/list`, server instructions, and the 42 tool-selection contracts in `evals/tool-routing.json` entirely offline. It is part of presubmit and never calls a model endpoint.

The real-model evaluation is explicitly opt-in. It makes one request per case to an OpenAI-compatible Chat Completions endpoint and may incur cost:

```bash
MCP_ROUTING_EVAL_ENDPOINT=https://api.example.com/v1/chat/completions \
MCP_ROUTING_EVAL_MODEL=model-name \
MCP_ROUTING_EVAL_API_KEY=secret \
npm run eval:routing
```

Omit `MCP_ROUTING_EVAL_API_KEY` for an unauthenticated local endpoint. Credentialed remote endpoints must use HTTPS; HTTP is accepted only for loopback. `MCP_ROUTING_EVAL_TIMEOUT_MS` optionally sets the per-request timeout. The default pass threshold is 100%; set `MCP_ROUTING_EVAL_MIN_PASS_RATE` to a value in `(0, 1]` for cross-model comparisons. The evaluator never prints the API key, endpoint, or endpoint error response body.

## Security Notice

This tool exposes browser content to MCP clients, allowing inspection, debugging, and modification of any data in the browser. Do not use it on pages containing sensitive information.

`evaluate_script.localFilePath` and the various `outputFile`/`filePath` parameters let the MCP process read or write host files. In production or shared environments, pass one or more `--allowedRoots` flags for a dedicated workspace; without them, local-file access is unrestricted. When `--allowedRoots` is enabled, `file:`, `view-source:file:`, and `filesystem:file:` browser pages are also rejected so browser navigation cannot bypass the directory boundary. To debug local pages, use a separate session without this option only when you explicitly accept local-file exposure.

## License

Apache-2.0
