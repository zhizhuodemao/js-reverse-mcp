# JS Reverse MCP

[中文](README.md) · [39 tools](docs/tool-reference.md) · [Architecture & Design](docs/design.en.md) · [Upgrade from 4.x](docs/migration-v5.md)

**An AI-native MCP server for browser JavaScript reverse engineering and dynamic debugging.**

Reshapes Chrome DevTools into orthogonal, low-noise, protocol-level anti-detection primitives so Antigravity, Claude Code, Codex, Cursor, and other MCP clients can trace network evidence, locate code in minified or inline scripts, debug live execution, and verify hypotheses in real Chrome.

## Design Philosophy (AI-Native)

> **Highest Principle**: Every tool, every parameter, and every returned field must justify what judgment it helps the AI make, what mistake it prevents, or which unnecessary round-trip it eliminates.

- **Mechanism over policy**: Tools expose orthogonal observation and control primitives with explicit hard boundaries, without hardcoding rigid reverse-engineering workflows.
- **Progressive disclosure**: Evidence retrieval follows **list/filter → bounded detail → exact local export**, keeping minified bundles and large payloads out of the model context by default.
- **Stealth by default**: Built on `@zhizhuodemao/patchright` (protocol-level stealth, with optional `--cloak` fingerprint patches). Network, WebSocket, and Debugger CDP domains initialize lazily on first use so page loads stay clean.
- **Honest evidence & state contracts**: Distinguishes _not found_, _not captured_, _search failed_, and _truncated_. Text and `structuredContent` render from a single typed domain result; invalidated targets, parameter conflicts, and uncertain side effects fail explicitly rather than degrading silently.

## Capabilities

All [39 tools](docs/tool-reference.md) are organized into four orthogonal domains:

| Domain                        | Capabilities                                                                                                   |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **Network & Protocol**        | Filtered HTTP listings and bounded details, `Set-Cookie` provenance, initiator stacks, WebSocket frames/groups |
| **Sources & Exact Export**    | Search across external, inline, and `eval` scripts, exact offset/line slices, lossless raw or formatted export |
| **Debugging & Execution**     | Code, XHR, DOM, event, and exception breakpoints; stepping; paused scope inspection; isolated/main/paused eval |
| **Environment & Interaction** | Multi-page and cross-origin iframe targeting, real input/clicks, init scripts, URL blocking, device emulation  |

## Quick Start

Requires [Node.js](https://nodejs.org/) **>= 22.12.0** and [Google Chrome](https://www.google.com/chrome/) stable.

```bash
# Antigravity CLI
agy mcp add js-reverse -- npx -y js-reverse-mcp

# Claude Code
claude mcp add js-reverse -- npx -y js-reverse-mcp

# Codex
codex mcp add js-reverse -- npx -y js-reverse-mcp
```

<details>
<summary>Generic JSON config (Antigravity App / IDE, Cursor, VS Code)</summary>

Merge this entry into your client's `mcpServers` config:

```json
{
  "mcpServers": {
    "js-reverse": {
      "command": "npx",
      "args": ["-y", "js-reverse-mcp"]
    }
  }
}
```

For VS Code, you can also run:

```bash
code --add-mcp '{"name":"js-reverse","command":"npx","args":["-y","js-reverse-mcp"]}'
```

</details>

## Runtime Modes & Safety Boundaries

- **Browser lifecycle**: Launches system Chrome with a dedicated persistent profile by default. Use `--session work` for a named persistent session, add `--restore-session` to reopen that profile’s previous tabs and windows, or use `--profile /path/to/profile` for an explicit user-data directory. Append `--isolated` for an ephemeral session, or see [Connect to an existing Chrome](docs/cdp-endpoint.en.md).
- **Authorization & filesystem scope**: Only debug pages you are authorized to inspect. Local file tools are unrestricted by default; pass `--allowedRoots /path/to/workspace` to confine file reads/writes (also blocks direct `file:` navigation).

**Further reading**: [Architecture & runtime contracts](docs/design.en.md) · [CLI options](docs/tool-reference.md#cli-configuration) · [Patchright anti-detection](docs/anti-detection-work.en.md) · [CloakBrowser](docs/cloak.en.md) · [Model API setup (Chinese)](docs/model-api-setup.md) · [Development & contributing](CONTRIBUTING.md)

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

## License

[Apache-2.0](LICENSE)
