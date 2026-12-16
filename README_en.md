# JS Reverse MCP

[中文](README.md) · [39 tools](docs/tool-reference.md) · [Upgrade from 4.x](docs/migration-v5.md)

**An MCP server for JavaScript reverse engineering and debugging in Chrome.**

Which function sends the request when you click Save? Ask Claude Code, Codex or Cursor to trace the call stack, find the exact statement in a minified script and pause there to inspect local variables.

## Quick start

Install [Node.js](https://nodejs.org/) **22.12.0 or later** and [Google Chrome](https://www.google.com/chrome/) stable. Choose one setup method.

| Client      | Run in your terminal                                 |
| ----------- | ---------------------------------------------------- |
| Claude Code | `claude mcp add js-reverse -- npx -y js-reverse-mcp` |
| Codex       | `codex mcp add js-reverse -- npx -y js-reverse-mcp`  |

<details>
<summary>Cursor, VS Code and other clients</summary>

For Cursor or another client that uses `mcpServers`, merge this entry into its MCP settings.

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

For VS Code, you can also run the following command.

```bash
code --add-mcp '{"name":"js-reverse","command":"npx","args":["-y","js-reverse-mcp"]}'
```

</details>

Restart your client and check that `js-reverse` appears in the tool list. Replace the URL in this prompt with a page you have permission to debug.

> Use js-reverse to open `http://localhost:3000` and list the JavaScript files the page loads. Find the script that renders the home page. Give me the file name, line number and evidence for your conclusion. Leave the page unchanged.

## Why does an input of 5 produce `tok-30`?

The [Chrome integration test](tests/e2e/mcp-e2e.e2e.ts) puts `computeToken` in a single-line `bundle.js`. A line number alone points to the entire bundle. Here's how an assistant can narrow it down.

| Question                               | How to verify it                                                                                                                                                                                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Where does the calculation happen?     | Search for `computeToken` with [`search_in_sources`](docs/tool-reference.md#search_in_sources). Pass the script ID and offset to [`get_script_source`](docs/tool-reference.md#get_script_source) to read the surrounding code. |
| What value reaches the multiplication? | Use [`set_breakpoint`](docs/tool-reference.md#set_breakpoint) at `const step2=step1*2;` and call `computeToken(5)`. At the pause, [`get_paused_info`](docs/tool-reference.md#get_paused_info) shows `step1 = 15`.              |
| Does the output match the prediction?  | Use [`step`](docs/tool-reference.md#step) to execute the multiplication, then resume. The test reads back `tok-30`.                                                                                                            |

The function computes `(5 + 10) × 2` and adds the prefix `tok-`.

## More questions to investigate

- **Which code sent a request?** Take the `reqid` from the [request list](docs/tool-reference.md#list_network_requests) and inspect its [initiator stack](docs/tool-reference.md#get_request_initiator). Stacks from before capture started are unavailable.
- **Which messages did an action trigger?** [Start WebSocket capture](docs/tool-reference.md#list_websocket_connections) before reproducing the action, then inspect [sent and received frames](docs/tool-reference.md#get_websocket_messages) for that connection.
- **How can I review a truncated preview?** Save the [script source](docs/tool-reference.md#save_script_source) or [request and response](docs/tool-reference.md#save_network_request) to a local file.

## Browser and file access

The server starts system Chrome with a separate persistent profile. Append `--isolated` for a temporary session or [connect to an existing browser](docs/cdp-endpoint.en.md).

**Only debug pages you have permission to inspect.** The client can read and change browser data. File tools have unrestricted local access by default. Append `--allowedRoots /path/to/workspace` to restrict reads and writes to an existing directory. This also blocks direct navigation to `file:` pages.

[Runtime guide](docs/design.en.md) · [All options](docs/tool-reference.md#cli-configuration) · [Patchright](docs/anti-detection-work.en.md) · [CloakBrowser](docs/cloak.en.md) · [Model API setup (Chinese)](docs/model-api-setup.md) · [Development and testing](CONTRIBUTING.md#development-and-testing)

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
