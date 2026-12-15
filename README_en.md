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

## Features

- **AI-native tool design**: tool granularity, output boundaries, and error guidance are designed around Agent decisions
- **Replayable workflows**: script source, raw network data, and binary results can be exported to local files and reused as later inputs
- **Breakpoint-context execution**: evaluate directly in paused call frames, inspect scope variables, step through code with source context
- **Script analysis**: list loaded JS, search code, get/save source, and auto-format large minified scripts
- **Network & WebSocket analysis**: request initiator stacks, XHR breakpoints, Set-Cookie detection, raw body/header export, WebSocket message grouping
- **Browser-state replay**: clear current-site cookies, cache, storage, and sessionStorage to reproduce cookie and anti-bot initialization flows
- **Headed + persistent by default**: visible browser, cookies and localStorage survive across sessions
- **Dedicated Patchright core**: uses a project-maintained Patchright fork that continuously addresses known shared upstream implementation characteristics
- **Optional anti-detection layer**: dedicated Patchright protocol-layer stealth by default; add `--cloak` for CloakBrowser on strong anti-bot sites

## Dedicated Patchright Fork

js-reverse-mcp no longer depends directly on the general Patchright distribution. It uses [`@zhizhuodemao/patchright`](https://www.npmjs.com/package/@zhizhuodemao/patchright), rebuilt specifically for this MCP and maintained in a dedicated repository.

- No direct dependency on the general Patchright distribution
- Protocol-level adjustments and a dedicated build for confirmed shared upstream implementation characteristics
- Anti-detection adjustments do not rely on page-level JavaScript injection
- Original evaluate, locator, and page-control capabilities remain available
- Ongoing maintenance in a repository dedicated to this MCP

Public documentation describes only the design boundary, not internal detection samples or implementation details. The fork aims to reduce confirmed shared implementation characteristics; it does not claim that browser automation is absolutely undetectable.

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

## AI-First Design

> **Highest Design Principle (AI-Native)**: Every tool, every parameter, and every returned field should be able to explain **what judgment it helps the AI make**, **what mistake it prevents**, or **which unnecessary tool call it eliminates**. At the same time, tools must report observation scope, truncation boundaries, and side-effect states honestly—never disguising uncollected data as a clean empty result or inferring an unverified state from a single symptom.

This principle serves as the shared bar for every bug fix, architectural refactor, and new capability in this project.

The core goal of this project is not "operate a browser". It is to let an AI Agent complete a real JavaScript reverse-engineering loop: open a page, pass risk checks, locate scripts, save source, set breakpoints, trigger behavior, inspect runtime state, export network material, reset state, and continue reasoning.

Several design choices show up throughout the codebase:

- **Tools are Agent primitives, not DevTools menu items**: `list_network_requests` can list an index, inspect a `reqid`, or export exact material with `outputFile`; `evaluate_script` can run in the page, in a paused call frame, and with one local file passed through `localFilePath`.
- **Outputs should guide the next action**: list output stays short and scannable; detail output is bounded; large results point to export paths; pending requests distinguish in-flight waiting from a paused debugger instead of blindly telling the Agent to resume or waiting forever.
- **Local files are the analysis workbench**: `save_script_source`, `list_network_requests(..., outputFile)`, and `evaluate_script(..., localFilePath)` let the Agent move between browser state, network captures, and local files without stuffing huge code or binary blobs into chat context.
- **State can be cleaned and replayed**: the default profile preserves login state; `--isolated` gives a disposable clean environment; `clear_site_data` clears current-site state for repeated cookie-generation, risk-control, and request-chain analysis.
- **Anti-detection serves the debugging loop**: silent CDP navigation, real viewport, Google referer, the dedicated Patchright fork, and CloakBrowser exist so the Agent can enter the target page and keep analyzing. This project is not a generic crawler framework.

## Anti-Detection (Supporting Capability)

Anti-detection is one of js-reverse-mcp's supporting capabilities. The wrapper itself injects **zero** JavaScript and runs no `Object.defineProperty` hacks — those would themselves become detectable. All anti-detection happens in two well-separated layers:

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

## Tools (32)

### Page & Navigation

| Tool              | Description                                                            |
| ----------------- | ---------------------------------------------------------------------- |
| `list_pages`      | List open browser pages with snapshot indices (read-only)              |
| `select_page`     | Select an open page by index as the target for subsequent tools        |
| `new_page`        | Open a URL in a new page (or reusable `about:blank`) and select it     |
| `navigate_page`   | Navigate, go back, forward, or reload the selected page                |
| `list_frames`     | List frames (main frame and iframes) with snapshot indices (read-only) |
| `select_frame`    | Select a frame by index within the selected page                       |
| `click_element`   | Strictly resolve and dispatch a real CDP click on one visible element  |
| `take_screenshot` | Capture a viewport or full-page screenshot (inline attachment or file) |

### Script Analysis

| Tool                 | Description                                                                 |
| -------------------- | --------------------------------------------------------------------------- |
| `list_scripts`       | List JavaScript scripts loaded in the selected debugger context (read-only) |
| `get_script_source`  | Read bounded source by line range or character offset (read-only)           |
| `save_script_source` | Save full JavaScript or WASM source to a local file                         |
| `search_in_sources`  | Search strings or regex across loaded scripts (read-only)                   |

### Breakpoints, Init Scripts & Execution Control

| Tool                 | Description                                                                          |
| -------------------- | ------------------------------------------------------------------------------------ |
| `set_breakpoint`     | Set a breakpoint by URL coords, `scriptId` coords (inline/eval), or text             |
| `break_on_xhr`       | Set an XHR/Fetch breakpoint by URL substring                                         |
| `remove_breakpoint`  | Remove one code breakpoint, one XHR breakpoint, or all breakpoints                   |
| `list_breakpoints`   | List active code and XHR/Fetch breakpoints (read-only)                               |
| `add_init_script`    | Register a main-world pre-load script for future navigations of the selected page    |
| `list_init_scripts`  | List active pre-load init scripts on the selected page (read-only)                   |
| `remove_init_script` | Remove one init script by ID or all on the selected page                             |
| `get_paused_info`    | Read pause state (`paused: false` while running), call stack, and scopes (read-only) |
| `pause_or_resume`    | Explicitly pause or resume execution                                                 |
| `step`               | Step `over`, `into`, or `out` and return frame location, args, and snippet           |

### Network & WebSocket

| Tool                         | Description                                                                             |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| `list_network_requests`      | Filter captured HTTP(S) requests or trace `Set-Cookie` by `cookieName` (read-only)      |
| `get_network_request`        | Read bounded inline details for one `reqid` (read-only)                                 |
| `save_network_request`       | Export exact unredacted headers/body/query data for one `reqid` to a local file         |
| `clear_network_requests`     | Clear the selected page's in-memory request queue, body cache, and initiator map        |
| `get_request_initiator`      | Get the JavaScript call stack that initiated one `reqid` (read-only)                    |
| `list_websocket_connections` | List captured WebSocket connections for the selected page (read-only)                   |
| `get_websocket_messages`     | Read retained frames, single-frame detail, or pattern groups for one `wsid` (read-only) |

### Browser State

| Tool              | Description                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------- |
| `list_cookies`    | List effective cookies for the selected page's HTTP(S) frames including `HttpOnly`/`Secure` (read-only) |
| `clear_site_data` | Clear current-site cookies, origin storage, and sessionStorage; optionally clear the global HTTP cache  |

### Runtime Evaluation

| Tool              | Description                                                                                               |
| ----------------- | --------------------------------------------------------------------------------------------------------- |
| `evaluate_script` | Evaluate JavaScript in running (isolated/main world) or paused call-frame context, with file export/input |

## Usage Examples

### Basic JS Reverse Engineering Workflow

1. **Open the target page**

```
Open https://example.com and list all loaded JS scripts
```

2. **Find target functions**

```
Search all scripts for code containing "encrypt"
```

3. **Set breakpoints**

```
Set a breakpoint at the entry of the encryption function
```

4. **Trigger and analyze**

```
Trigger an action on the page, then inspect arguments, call stack and scope variables when the breakpoint hits
```

### WebSocket Protocol Analysis

```
List WebSocket connections, analyze message patterns, view messages of specific types
```

### Agent-Friendly Full Capture Flow

Navigation intentionally stays CDP-silent during the first page load. The recommended flow is to pass risk controls first, then reload with collectors active:

```
1. Open the target page with new_page
2. Call list_network_requests to activate collectors
3. Reload with navigate_page(type="reload")
4. Call list_network_requests again to inspect the complete request list
5. Inspect a key reqid with get_network_request or export exact data with save_network_request
```

### Cookie / Risk-Control Replay Flow

```
1. Inspect effective cookies (including HttpOnly) with list_cookies, or reset site state with clear_site_data
2. Reload with navigate_page(type="reload")
3. Use list_network_requests to find cookie-setting or sensor-submitting requests
4. Export requestBody / responseHeaders / responseBody via save_network_request
5. Use evaluate_script + localFilePath to recompute or verify in page context
```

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

`npm run eval:routing:validate` checks the actual MCP `tools/list`, server instructions, and the 30 tool-selection contracts in `evals/tool-routing.json` entirely offline. It is part of presubmit and never calls a model endpoint.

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
