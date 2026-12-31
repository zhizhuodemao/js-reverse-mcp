/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import './polyfill.js';

import * as fs from 'node:fs';
import * as path from 'node:path';

import {
  closeActiveBrowser,
  closeBrowser,
  ensureBrowserConnected,
  ensureBrowserLaunched,
} from './browser.js';
import type {BrowserResult} from './browser.js';
import {parseArguments} from './cli.js';
import {executeTool} from './executeTool.js';
import {configureAllowedRoots, getAllowedRoots} from './LocalFileAccess.js';
import {logger, saveLogsToFile, warnAboutUnsafeDebugLogging} from './logger.js';
import {McpContext} from './McpContext.js';
import {Mutex} from './Mutex.js';
import {
  McpServer,
  StdioServerTransport,
  type CallToolResult,
  SetLevelRequestSchema,
} from './third_party/index.js';
import {ALL_TOOLS} from './tools/registry.js';
import {
  createStrictInputSchema,
  TOOL_OUTPUT_SCHEMA,
  type ToolDefinition,
} from './tools/ToolDefinition.js';

// Read the version from package.json at runtime so it never drifts from the
// published package. Releases here are driven by `npm version` + a git tag, not
// release-please, so a hardcoded constant would go stale.
const VERSION = (
  JSON.parse(
    fs.readFileSync(
      path.join(import.meta.dirname, '../../package.json'),
      'utf8',
    ),
  ) as {version: string}
).version;

const SERVER_INSTRUCTIONS = `Hard boundaries and state lifetimes:
- Scoping: network, WebSocket, cookies, and init scripts are scoped to the selected page; frames, clicks, evaluate_script, scripts, and breakpoints are scoped to the selected frame/debugger context.
- Non-retroactive capture: HTTP, initiator, and WebSocket capture starts lazily and cannot recover earlier events; HTTP requests are retained in a 5000-entry FIFO queue, and reqids/wsids are session-unique and never reused across pages or clears.
- Ephemeral IDs: scriptIds expire on navigation or debugger target change; callFrameIds and frameIndex expire on step or resume; pageIdx and frameIdx snapshot indices shift when pages or frames change.
- Coordinates and limits: line numbers are 1-based and column numbers are 0-based; inline network/source/eval outputs are size-bounded and may be truncated or redacted.
- Visibility and filesystem: document.cookie cannot read HttpOnly cookies; file writes enforce --allowedRoots and reject existing destinations unless confirmOverwrite=true.`;

export const args = parseArguments(VERSION);
configureAllowedRoots(args.allowedRoots);
warnAboutUnsafeDebugLogging();

const logFile = args.logFile ? saveLogsToFile(args.logFile) : undefined;

logger(`Starting Chrome DevTools MCP Server v${VERSION}`);
const server = new McpServer(
  {
    name: 'js-reverse',
    title: 'JS Reverse Engineering MCP Server',
    description: `Agent-oriented JavaScript reverse engineering through Chrome DevTools (v${VERSION}): inspect HTTP and WebSocket evidence, trace Set-Cookie provenance and request initiators, search scripts, debug breakpoints, and perform controlled page interactions. Patchright provides the supporting anti-detection browser layer.`,
    version: VERSION,
  },
  {
    capabilities: {logging: {}},
    instructions: SERVER_INSTRUCTIONS,
  },
);
server.server.setRequestHandler(SetLevelRequestSchema, () => {
  return {};
});

let context: McpContext | undefined;

// No JS-level init scripts — Patchright's protocol-layer stealth handles
// automation signal suppression. JS patches (Error.prepareStackTrace, screen
// property overrides, fake chrome.runtime) actually CAUSE detection because
// anti-bot systems check for Object.defineProperty tampering. Source-level
// fingerprint patches (canvas/WebGL/GPU) are opt-in via --cloak.

async function getContext(): Promise<McpContext> {
  let result: BrowserResult;
  if (args.browserUrl) {
    result = await ensureBrowserConnected({
      browserURL: args.browserUrl,
      background: args.background,
    });
  } else {
    result = await ensureBrowserLaunched({
      isolated: args.isolated,
      background: args.background,
      logFile,
      cloak: args.cloak,
    });
  }

  if (!context || context.browserContext !== result.context) {
    context?.dispose();
    context = await McpContext.from(
      result.context,
      logger,
      result.backgroundPages,
    );
  }
  return context;
}

const logDisclaimers = () => {
  const roots = getAllowedRoots();
  console.error(
    `js-reverse-mcp exposes content of the browser instance to the MCP clients allowing them to inspect,
debug, and modify any data in the browser or DevTools.
Avoid sharing sensitive or personal information that you do not want to share with MCP clients.

Some tools can read from and write to the local filesystem. ${
      roots
        ? `Access is restricted to: ${roots.join(', ')}`
        : 'No allowed roots are configured, so local-file access is unrestricted. Use --allowedRoots to restrict it.'
    }`,
  );
};

const toolMutex = new Mutex();
const debuggerMutex = new Mutex();
const lifecycleMutex = new Mutex();
const SHUTDOWN_TIMEOUT_MS = 5_000;

async function closeBrowserSession() {
  context?.dispose();
  context = undefined;
  return await closeActiveBrowser('close_browser tool');
}

function getErrorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function registerTool(tool: ToolDefinition): void {
  const {category, ...annotations} = tool.annotations;
  server.registerTool(
    tool.name,
    {
      description: tool.description,
      inputSchema: createStrictInputSchema(tool.schema),
      outputSchema: tool.outputSchema ?? TOOL_OUTPUT_SCHEMA,
      annotations,
      _meta: {'io.github.zhizhuodemao/category': category},
    },
    (params, extra): Promise<CallToolResult> => {
      return executeTool(tool, params as Record<string, unknown>, {
        mutex: toolMutex,
        debuggerMutex,
        lifecycleMutex,
        getContext,
        closeBrowserSession,
        signal: extra.signal,
        log: message => logger(message),
      });
    },
  );
}

let shuttingDown = false;

function requestShutdown(reason: string, exitCode: number): void {
  void shutdown(reason, exitCode);
}

async function shutdown(reason: string, exitCode: number): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  logger(`Shutdown requested: ${reason}`);

  await withShutdownTimeout(
    (async () => {
      context?.dispose();
      context = undefined;

      await closeBrowser(reason);

      await server.close().catch(error => {
        logger('Failed to close MCP server during shutdown', error);
      });

      await closeLogFile();
    })(),
    reason,
  );

  process.exit(exitCode);
}

async function withShutdownTimeout(
  promise: Promise<void>,
  reason: string,
): Promise<void> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>(resolve => {
    timeoutId = setTimeout(() => {
      logger(
        `Shutdown cleanup timed out after ${SHUTDOWN_TIMEOUT_MS}ms: ${reason}`,
      );
      resolve();
    }, SHUTDOWN_TIMEOUT_MS);
  });

  await Promise.race([promise, timeout]);
  if (timeoutId) {
    clearTimeout(timeoutId);
  }
}

function closeLogFile(): Promise<void> {
  if (!logFile || logFile.destroyed || logFile.writableEnded) {
    return Promise.resolve();
  }

  return new Promise(resolve => {
    logFile.end(resolve);
  });
}

function getStreamErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

process.on('SIGINT', () => requestShutdown('SIGINT', 130));
process.on('SIGTERM', () => requestShutdown('SIGTERM', 143));
process.on('SIGHUP', () => requestShutdown('SIGHUP', 129));
process.on('disconnect', () => requestShutdown('process disconnect', 0));

process.stdin.on('end', () => requestShutdown('stdin end', 0));
process.stdin.on('close', () => requestShutdown('stdin close', 0));
process.stdin.on('error', error => {
  requestShutdown(`stdin error: ${getErrorText(error)}`, 1);
});

process.stdout.on('error', error => {
  const code = getStreamErrorCode(error);
  requestShutdown(
    code === 'EPIPE' || code === 'ECONNRESET'
      ? `stdout ${code}`
      : `stdout error: ${getErrorText(error)}`,
    code === 'EPIPE' || code === 'ECONNRESET' ? 0 : 1,
  );
});

for (const tool of ALL_TOOLS) {
  registerTool(tool);
}

const transport = new StdioServerTransport();
await server.connect(transport);
logger('Chrome DevTools MCP Server connected');
logDisclaimers();
