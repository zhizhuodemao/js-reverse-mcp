/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import {assertBrowserUrlAllowed} from './LocalFileAccess.js';
import {formatLogValue, formatToolErrorLog} from './logger.js';
import {McpResponse} from './McpResponse.js';
import type {Mutex} from './Mutex.js';
import type {CallToolResult} from './third_party/index.js';
import {zod} from './third_party/index.js';
import {runAbortableOperation} from './ToolCallRunner.js';
import {normalizeToolError, ToolError} from './ToolError.js';
import type {NormalizeToolErrorOptions} from './ToolError.js';
import type {Context, ToolDefinition} from './tools/ToolDefinition.js';

export const DEFAULT_TOOL_TIMEOUT_MS = 35_000;

export const PAGE_RECOVERY_TOOLS = new Set([
  'list_pages',
  'new_page',
  'navigate_page',
  'select_page',
]);

export function createErrorResult(
  toolName: string,
  error: unknown,
  options?: NormalizeToolErrorOptions,
): CallToolResult {
  const normalized = normalizeToolError(error, options);
  return {
    content: [
      {
        type: 'text',
        text: `[${normalized.code}] ${normalized.message}`,
      },
    ],
    structuredContent: {
      ok: false,
      tool: toolName,
      summary: normalized.message,
      error: {
        code: normalized.code,
        message: normalized.message,
        retryable: normalized.retryable,
      },
    },
    isError: true,
  };
}

export interface ExecuteToolOptions {
  mutex: Mutex;
  getContext: () => Promise<Context>;
  defaultTimeoutMs?: number;
  signal?: AbortSignal;
  log?: (message: string) => void;
  assertUrlAllowed?: (url: string) => void;
}

/**
 * Executes one MCP tool call through the shared execution pipeline:
 * global mutex -> context resolution -> URL guard -> capability init ->
 * handler -> post-action URL guard -> pure response serialization.
 */
export async function executeTool(
  tool: ToolDefinition,
  params: Record<string, unknown>,
  options: ExecuteToolOptions,
): Promise<CallToolResult> {
  const defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
  const assertUrlAllowed = options.assertUrlAllowed ?? assertBrowserUrlAllowed;
  const log = options.log;

  const allowedKeys = new Set(Object.keys(tool.schema));
  const unknownKeys = Object.keys(params).filter(key => !allowedKeys.has(key));
  if (unknownKeys.length > 0) {
    return createErrorResult(
      tool.name,
      new ToolError(
        'INVALID_ARGUMENT',
        `Unrecognized parameter(s) for ${tool.name}: ${unknownKeys.join(', ')}.`,
      ),
    );
  }

  let guard: InstanceType<typeof Mutex.Guard>;
  try {
    guard = await options.mutex.acquire({
      timeoutMs: defaultTimeoutMs,
      signal: options.signal,
    });
  } catch (error) {
    // Failed before the tool handler started — zero side effects occurred.
    return createErrorResult(tool.name, error, {readOnly: true});
  }

  try {
    log?.(`${tool.name} request: ${formatLogValue(params)}`);
    // Browser startup is shared across callers and can legitimately take
    // longer than an ordinary tool call (notably the first cloak setup).
    // Keep the mutex until the shared start settles, then apply the tool's
    // execution budget to the actual operation.
    const context = await options.getContext();
    log?.(`${tool.name} context: resolved`);

    const timeoutMs = tool.timeoutMs ?? defaultTimeoutMs;
    return await runAbortableOperation(
      async signal => {
        signal.throwIfAborted();

        if (!PAGE_RECOVERY_TOOLS.has(tool.name)) {
          assertUrlAllowed(context.getSelectedPage().url());
        }
        await context.ensureCapabilities(tool.capabilities ?? []);
        signal.throwIfAborted();

        const response = new McpResponse();
        await tool.handler(
          {
            params,
            signal,
          },
          response,
          context,
        );

        if (!PAGE_RECOVERY_TOOLS.has(tool.name)) {
          assertUrlAllowed(context.getSelectedPage().url());
        }

        const content = response.toContent(tool.name);
        const structuredContent = response.createStructuredContent(tool.name);
        if (tool.outputSchema) {
          const parsed = zod
            .object(tool.outputSchema)
            .safeParse(structuredContent);
          if (!parsed.success) {
            throw new ToolError(
              'INTERNAL',
              `Tool "${tool.name}" produced structured output violating its outputSchema: ${parsed.error.message}`,
            );
          }
        }
        return {
          content,
          structuredContent,
        };
      },
      {
        timeoutMs,
        timeoutMessage: `Tool "${tool.name}" timed out after ${timeoutMs}ms`,
        signal: options.signal,
      },
    );
  } catch (err) {
    const errorOptions: NormalizeToolErrorOptions = {
      readOnly: tool.annotations.readOnlyHint,
    };
    const normalized = normalizeToolError(err, errorOptions);
    log?.(formatToolErrorLog(tool.name, normalized));
    return createErrorResult(tool.name, normalized, errorOptions);
  } finally {
    guard.dispose();
  }
}
