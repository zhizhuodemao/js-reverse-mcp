/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {CallFrame, DebuggerContext} from '../DebuggerContext.js';
import {
  buildScriptLineIndex,
  documentToScriptLocation,
  getRawLineAt,
} from '../domains/sources/sourceCoordinates.js';
import {ToolError} from '../ToolError.js';

import type {Response} from './ToolDefinition.js';

export function requireDebuggerEnabled(debugger_: DebuggerContext): void {
  if (!debugger_.isEnabled()) {
    throw new ToolError(
      'PRECONDITION_FAILED',
      'Debugger is not enabled. Select a page and retry.',
    );
  }
}

export function throwToolFailure(
  code: 'CDP_ERROR' | 'IO_ERROR',
  prefix: string,
  error: unknown,
): never {
  if (error instanceof ToolError) {
    throw error;
  }
  throw new ToolError(
    code,
    `${prefix}: ${error instanceof Error ? error.message : String(error)}`,
    {cause: error, retryable: code === 'CDP_ERROR'},
  );
}

export interface StepSummaryData {
  args?: string;
  snippet?: string;
}

/**
 * After a step command, append a concise summary of where execution stopped.
 * Shows: function name, location (1-based line, 0-based column), arguments, and a small code snippet.
 */
export async function appendStepSummary(
  response: Response,
  debugger_: DebuggerContext,
  action: string,
  frame: CallFrame,
): Promise<StepSummaryData> {
  const line = frame.location.lineNumber + 1; // CDP lineNumber is 0-based
  const col = frame.location.columnNumber; // 0-based column
  const funcName = frame.functionName || '<anonymous>';
  const url = frame.url || `script:${frame.location.scriptId}`;
  const shortUrl = url.split('/').pop() || url;
  const summary: StepSummaryData = {};

  response.appendResponseLine(
    `${action} → ${shortUrl}:${line}:${col}, function ${funcName}`,
  );

  // Show function arguments via evaluateOnCallFrame
  try {
    const argsResult = await debugger_.evaluateOnCallFrame(
      frame.callFrameId,
      `(() => { try { return JSON.stringify(Array.from(arguments)).slice(0, 500); } catch(e) { return String(arguments.length) + ' args'; } })()`,
      {returnByValue: true},
    );
    if (argsResult.result.value && !argsResult.exceptionDetails) {
      summary.args = String(argsResult.result.value);
      response.appendResponseLine(`  args: ${summary.args}`);
    }
  } catch {
    // arguments not available (e.g. arrow function or global scope)
  }

  // Show a small code snippet around the exact column position
  try {
    const result = await debugger_.getScriptSource(frame.location.scriptId);
    const scriptOrigin =
      typeof debugger_.getScriptById === 'function'
        ? debugger_.getScriptById(frame.location.scriptId)
        : undefined;
    const localLoc = documentToScriptLocation(scriptOrigin, frame.location);
    const lineContent = getRawLineAt(
      buildScriptLineIndex(result.scriptSource),
      localLoc.lineNumber,
    );
    if (lineContent) {
      const snippetLen = 200;
      const half = Math.floor(snippetLen / 2);
      const c = localLoc.columnNumber;
      const s = Math.max(0, c - half);
      const e = Math.min(lineContent.length, s + snippetLen);
      const prefix = s > 0 ? '...' : '';
      const suffix = e < lineContent.length ? '...' : '';
      summary.snippet = `${prefix}${lineContent.substring(s, e)}${suffix}`;
      response.appendResponseLine(`  > ${summary.snippet}`);
    }
  } catch {
    // Source unavailable
  }

  return summary;
}
