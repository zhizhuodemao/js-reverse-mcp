# 本地开发与测试

[English](#development-and-testing)

使用 `.nvmrc` 指定的 Node.js 版本，在仓库根目录运行下方命令。运行端到端测试需要 Chrome，非标准路径可以通过 `CHROME_BIN` 指定。

```bash
npm ci
npm run build
npm test
npm run test:e2e
```

调试本地修改时，客户端的启动命令用 `node`，唯一参数用 `build/src/index.js` 的绝对路径。修改源码后重新构建并重启 MCP 服务。验证已发布版本时，在仓库外运行 `npx -y js-reverse-mcp --version`，避免同名项目影响 npm 解析。

工具变更后运行 `npm run docs`，提交前运行 `npm run presubmit`。CI 还会在独立目录安装生成的 npm 包，用真实 Chrome 运行端到端测试。

## 路由评测

`npm run eval:routing:validate` 离线检查工具定义、服务指令和 [Agent 路由用例](evals/tool-routing.json)，已纳入 `presubmit`。要评估真实模型，设置下表中的环境变量并运行 `npm run eval:routing`。该命令会向模型服务发送请求，可能产生费用。

# Development and testing

Run the commands above from the repository root using the Node.js version in `.nvmrc`. Chrome is required for E2E tests. Set `CHROME_BIN` if it is installed in a nonstandard location.

To test local changes, configure the MCP client to run `node` with the absolute path to `build/src/index.js` as its only argument. Rebuild and restart the server after source changes. To check a published version, run `npx -y js-reverse-mcp --version` outside the checkout so npm can resolve the package independently.

Run `npm run docs` after changing tools and `npm run presubmit` before committing. CI also installs the tarball in a clean directory and runs the Chrome suite against that installation.

## Agent routing evaluation

`npm run eval:routing:validate` checks tool definitions, server instructions and [routing cases](evals/tool-routing.json) offline as part of `presubmit`. To test a live model, set the variables below and run `npm run eval:routing`. Live calls may incur charges.

| 环境变量 / Variable              | 用途 / Purpose                                                                                                                    |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `MCP_ROUTING_EVAL_ENDPOINT`      | OpenAI-compatible Chat Completions URL. 携带凭据时，仅本机回环地址允许 HTTP / With credentials, HTTP is allowed only on loopback. |
| `MCP_ROUTING_EVAL_MODEL`         | 模型名 / Model name                                                                                                               |
| `MCP_ROUTING_EVAL_API_KEY`       | 按需设置，带凭据时使用 HTTPS / Optional for unauthenticated endpoints.                                                            |
| `MCP_ROUTING_EVAL_TIMEOUT_MS`    | 请求超时，毫秒 / Request timeout in milliseconds                                                                                  |
| `MCP_ROUTING_EVAL_MIN_PASS_RATE` | 最低通过率，默认为 1 / Minimum pass rate in `(0, 1]`, default `1`                                                                 |
