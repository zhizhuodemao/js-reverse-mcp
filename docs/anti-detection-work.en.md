# Anti-Detection Layers & Boundaries

English | [中文](anti-detection-work.md)

Anti-detection in `js-reverse-mcp` is split across two orthogonal layers: the **protocol layer** (dedicated Patchright fork) and an optional **source layer** (CloakBrowser binary). The MCP wrapper itself performs **zero implicit JS injection and zero `Object.defineProperty` stealth hacks**—it only enforces lazy CDP activation and isolated profiles.

## 1. Layered Architecture

```text
Surface visible to site JS
├── Protocol layer: @zhizhuodemao/patchright (default and --cloak)
│   • Skips Runtime.enable / Console.enable CDP leaks
│   • Evaluates in isolated worlds by default
│   • Strips automation launch flags (e.g. --enable-automation)
└── Source layer: CloakBrowser binary (--cloak only)
    • Platform C++ patches (navigator.webdriver, canvas, WebGL, audio, GPU, TLS)
    • Consistent fingerprint derived from a persisted per-profile seed
```

## 2. Wrapper-Level Safeguards

1. **Capability-scoped lazy CDP**: Navigation (`new_page`, `navigate_page`), page/frame tools (`list_pages`, `select_page`, `list_frames`, `select_frame`), `list_cookies`, and running-page `evaluate_script` **never trigger `Debugger.enable`**. CDP domains initialize only when a tool explicitly declares `capabilities` in `src/executeTool.ts`.
2. **Zero implicit JS stealth injection**: The server never injects stealth scripts on startup. `add_init_script` is strictly opt-in and per-page (via `Page.addScriptToEvaluateOnNewDocument`) for explicit reverse-engineering hooks, not stealth spoofing.
3. **Explicit Referer**: `new_page` and `navigate_page` do not inject a hidden referer; pass `referer` explicitly when a specific referrer is needed.
4. **Real OS viewport & headed-only**: Disables Playwright's fake 1280×720 viewport (`viewport: null`), enforces `headless: false`, and passes `--test-type` solely as a UX flag to suppress Chrome's unsupported-flag banner.
5. **Physically isolated profiles**: System Chrome uses `~/.cache/chrome-devtools-mcp/chrome-profile` and `--cloak` uses `~/.cache/chrome-devtools-mcp/cloak-profile` so incompatible Chromium caches never collide.

## 3. Maintenance Guardrails

- **No JS-level stealth patches in the wrapper**: Overriding `navigator.*`, `screen.*`, or `chrome.*` via `Object.defineProperty` leaves detectable descriptor, `Error.stack`, and `.toString()` artifacts.
- **No ad-hoc CLI fingerprint spoofing flags**: Hardcoded `--lang`, `--window-size`, or `--fingerprinting-*` flags become fingerprint signals themselves and drift across Chrome releases.
- **Do not attach `capabilities: ['debugger']` to non-debugger tools**: Keep `Debugger.enable` strictly opt-in.

## 4. Known Residual Signals

These artifacts are inherent to CDP-controlled Chrome and must not be patched in JS:

| Signal                                           | Observed Value                 | Note                                    |
| ------------------------------------------------ | ------------------------------ | --------------------------------------- |
| `chrome.runtime` / `chrome.app`                  | `undefined`                    | Hidden by Chrome under CDP control      |
| Isolated-world marker in `evaluate_script` stack | Visible only inside eval stack | Artifact of Patchright's isolated world |

## Further Reading

- `--cloak` setup and troubleshooting: [cloak.en.md](cloak.en.md)
- Design philosophy & architecture: [design.en.md](design.en.md)
- CloakBrowser: https://github.com/CloakHQ/CloakBrowser
- Patchright: https://github.com/Kaliiiiiiiiii-Vinyzu/patchright-nodejs
