# JS Reverse MCP

[中文](README.md) · [41 tools](docs/tool-reference.md) · [Architecture & Design](docs/design.en.md) · [Upgrade from 4.x](docs/migration-v5.md)

[![js-reverse-mcp × MoZhenZhen](images/mozhenzhen-zh-2x1-js-reverse-mcp.jpg)](https://mozhenzhen.com/go/js-reverse-mcp)

🐼 **Partner Recommendation: Check [MoZhenZhen (模真真)](https://mozhenzhen.com/go/js-reverse-mcp) before paying for AI—compare prices, verify real models, and avoid bad plans**

- 🏷️ **Price & Plan Comparison**: 1,970+ models and 490K+ quotes comparing API relays, monthly coding plans by usage value, and official subscriptions/gift cards across 163 regions.
- 🛡️ **Model Verification & Reviews**: 10,900+ relay providers and 167K+ public verification reports plus pelican-drawing benchmarks to check real reputations and spot fake or degraded models.
- 🧭 **Accounts & Setup Guides**: 2,500+ vendors and 49K+ listings (accounts/top-ups/seats) with pricing and warranty clarity, plus onboarding guides for mainstream AI tools.
- 🎁 **Free Credits & Keyless MCP**: Daily updates on official free tiers and community relays, 6,700+ AI tools (5,400+ open source), and keyless MCP & Skill integration.
- ⭐ **100% free for users · Does not sell any AI services — rankings and verification are purely data-driven** 👉 Explore: [mozhenzhen.com](https://mozhenzhen.com/go/js-reverse-mcp)

---

**An AI-native MCP server for browser JavaScript reverse engineering and dynamic debugging.**

Reshapes Chrome DevTools into orthogonal, low-noise, protocol-level anti-detection primitives so Antigravity, Claude Code, Codex, Cursor, and other MCP clients can trace network evidence, locate code in minified or inline scripts, debug live execution, and verify hypotheses in real Chrome.

## Design Philosophy (AI-Native)

> **Highest Principle**: Every tool, every parameter, and every returned field must justify what judgment it helps the AI make, what mistake it prevents, or which unnecessary round-trip it eliminates.

- **Mechanism over policy**: Tools expose orthogonal observation and control primitives with explicit hard boundaries, without hardcoding rigid reverse-engineering workflows.
- **Progressive disclosure**: Evidence retrieval follows **list/filter → bounded detail → exact local export**, keeping minified bundles and large payloads out of the model context by default.
- **Stealth by default**: Built on `@zhizhuodemao/patchright` (protocol-level stealth, with optional `--cloak` fingerprint patches). Network, WebSocket, and Debugger CDP domains initialize lazily on first use so page loads stay clean.
- **Honest evidence & state contracts**: Distinguishes _not found_, _not captured_, _search failed_, and _truncated_. Text and `structuredContent` render from a single typed domain result; invalidated targets, parameter conflicts, and uncertain side effects fail explicitly rather than degrading silently.

## Capabilities

All [41 tools](docs/tool-reference.md) are organized into four orthogonal domains:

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

- **Browser lifecycle**: Launches system Chrome with a dedicated persistent profile by default. Append `--isolated` for an ephemeral session, or see [Connect to an existing Chrome](docs/cdp-endpoint.en.md).
- **Background operation**: Add `--background` to start Chrome minimized; it can be combined with `--isolated`. Connecting with `--browserUrl` leaves the existing window state unchanged. Opening or selecting a tab in the background can give MCP a different target from the tab on screen. To take over, call [`select_page`](docs/tool-reference.md#select_page) with `activate: true`. This mode conflicts with `--cloak`.
- **Authorization & filesystem scope**: Only debug pages you are authorized to inspect. Local file tools are unrestricted by default; pass `--allowedRoots /path/to/workspace` to confine file reads/writes (also blocks direct `file:` navigation).

**Further reading**: [Architecture & runtime contracts](docs/design.en.md) · [CLI options](docs/tool-reference.md#cli-configuration) · [Patchright anti-detection](docs/anti-detection-work.en.md) · [CloakBrowser](docs/cloak.en.md) · [Development & contributing](CONTRIBUTING.md)

## License

[Apache-2.0](LICENSE)
