/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {zod} from '../third_party/index.js';
import {ToolError} from '../ToolError.js';
import {paginateOrThrow} from '../utils/pagination.js';

import {ToolCategory} from './categories.js';
import {requireDebuggerEnabled, throwToolFailure} from './debuggerHelpers.js';
import {
  createToolOutputSchema,
  defineTool,
  PAGINATION_OUTPUT_SCHEMA,
  paginationSchema,
} from './ToolDefinition.js';

/**
 * Remove breakpoint(s). Supports removing a single code breakpoint by ID,
 * a single XHR breakpoint by URL, or all breakpoints at once.
 */
export const removeBreakpoint = defineTool({
  name: 'remove_breakpoint',
  description:
    'Removes a known code breakpoint, XHR/Fetch breakpoint, or every MCP-managed breakpoint after explicit confirmation. Use breakpointId from set_breakpoint_on_text/list_breakpoints for remove_code, or reuse the exact URL pattern from break_on_xhr/list_breakpoints for remove_xhr. Removal does not resume an already paused page; call pause_or_resume(action="resume") separately after inspection.',
  annotations: {
    title: 'Remove Breakpoint',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
  },
  capabilities: ['debugger'],
  outputSchema: createToolOutputSchema({
    action: zod.enum(['remove_code', 'remove_xhr', 'remove_all']),
    removed: zod.record(zod.string(), zod.unknown()),
  }),
  schema: {
    action: zod
      .enum(['remove_code', 'remove_xhr', 'remove_all'])
      .describe(
        'Required removal mode: remove_code needs breakpointId, remove_xhr needs url, and remove_all removes both kinds.',
      ),
    breakpointId: zod
      .string()
      .optional()
      .describe(
        'Current breakpoint ID returned by set_breakpoint_on_text or list_breakpoints. Used only with action="remove_code"; list again after a debugger/page-session rebuild because restoration may assign a new ID.',
      ),
    url: zod
      .string()
      .optional()
      .describe(
        'Exact URL substring pattern previously passed to break_on_xhr or returned by list_breakpoints (may be empty string if set with ""). Used only with action="remove_xhr".',
      ),
  },
  handler: async (request, response, context) => {
    const debugger_ = context.debuggerContext;

    requireDebuggerEnabled(debugger_);

    const {action, breakpointId, url} = request.params;

    try {
      if (action === 'remove_code') {
        if (!breakpointId) {
          throw new ToolError(
            'INVALID_ARGUMENT',
            'action=remove_code requires breakpointId.',
          );
        }
        if (url !== undefined) {
          throw new ToolError(
            'INVALID_ARGUMENT',
            'url is not valid with action=remove_code.',
          );
        }
        // Remove a single code breakpoint by ID
        await debugger_.removeBreakpoint(breakpointId);
        response.appendResponseLine(`Breakpoint ${breakpointId} removed.`);
        response.setStructuredContent({
          action,
          removed: {kind: 'code', breakpointId},
        });
      } else if (action === 'remove_xhr') {
        if (url === undefined) {
          throw new ToolError(
            'INVALID_ARGUMENT',
            'action=remove_xhr requires url.',
          );
        }
        if (breakpointId !== undefined) {
          throw new ToolError(
            'INVALID_ARGUMENT',
            'breakpointId is not valid with action=remove_xhr.',
          );
        }
        // Remove a single XHR breakpoint by URL
        await debugger_.removeXHRBreakpoint(url);
        response.appendResponseLine(`XHR breakpoint for "${url}" removed.`);
        response.setStructuredContent({
          action,
          removed: {kind: 'xhr', url},
        });
      } else {
        if (breakpointId !== undefined || url !== undefined) {
          throw new ToolError(
            'INVALID_ARGUMENT',
            'action=remove_all does not accept breakpointId or url.',
          );
        }
        // Remove all breakpoints (code + XHR)
        const codeCount = debugger_.getBreakpoints().length;
        const xhrCount = debugger_.getXHRBreakpoints().length;
        if (codeCount === 0 && xhrCount === 0) {
          response.appendResponseLine('No active breakpoints to remove.');
          response.setStructuredContent({
            action,
            removed: {codeCount: 0, xhrCount: 0},
          });
          return;
        }
        const result = await debugger_.removeAllBreakpoints();
        if (result.failedCode.length || result.failedXHR.length) {
          throw new ToolError(
            'CDP_ERROR',
            `Breakpoint removal was partial: removed ${result.removedCode} code and ${result.removedXHR} XHR; failed ${result.failedCode.length} code and ${result.failedXHR.length} XHR. List breakpoints to inspect what remains.`,
            {retryable: true},
          );
        }
        const parts: string[] = [];
        if (result.removedCode > 0) parts.push(`${result.removedCode} code`);
        if (result.removedXHR > 0) parts.push(`${result.removedXHR} XHR`);
        response.appendResponseLine(
          `Removed ${parts.join(' + ')} breakpoint(s).`,
        );
        response.setStructuredContent({
          action,
          removed: {
            codeCount: result.removedCode,
            xhrCount: result.removedXHR,
          },
        });
      }

      if (debugger_.isPaused()) {
        response.appendResponseLine(
          'Execution is still paused. Use pause_or_resume(action="resume") when you are ready to continue.',
        );
      }
    } catch (error) {
      throwToolFailure('CDP_ERROR', 'Breakpoint removal failed', error);
    }
  },
});

/**
 * List all active breakpoints.
 */
export const listBreakpoints = defineTool({
  name: 'list_breakpoints',
  description:
    'Inspects code and XHR/Fetch breakpoints managed by this MCP session before reproducing an action or cleaning up debugger state. Returns current code breakpointIds and the exact XHR URL patterns needed by remove_breakpoint; URL-backed definitions are restored after navigation when possible, but a rebuilt debugger session may assign new IDs. This does not show why or where execution is currently paused—use get_paused_info for the active call stack.',
  annotations: {
    title: 'List Breakpoints',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: true,
  },
  capabilities: ['debugger'],
  outputSchema: createToolOutputSchema({
    breakpoints: zod.array(zod.record(zod.string(), zod.unknown())).optional(),
    pagination: PAGINATION_OUTPUT_SCHEMA.optional(),
  }),
  schema: paginationSchema,
  handler: async (request, response, context) => {
    const debugger_ = context.debuggerContext;

    requireDebuggerEnabled(debugger_);

    const breakpoints = debugger_.getBreakpoints();
    const xhrBreakpoints = debugger_.getXHRBreakpoints();
    const entries = [
      ...breakpoints.map(breakpoint => ({
        kind: 'code' as const,
        breakpoint,
      })),
      ...xhrBreakpoints.map(url => ({kind: 'xhr' as const, url})),
    ];

    const paginated = paginateOrThrow(entries, {
      pageSize: request.params.pageSize,
      pageIdx: request.params.pageIdx,
    });
    const pagination = paginated.meta;

    if (breakpoints.length === 0 && xhrBreakpoints.length === 0) {
      response.appendResponseLine('No active breakpoints.');
      response.setStructuredContent({breakpoints: [], pagination});
      return;
    }

    response.appendResponseLine(
      `Active breakpoints (${breakpoints.length} code, ${xhrBreakpoints.length} XHR/Fetch):\n`,
    );

    response.appendResponseLine(
      `Showing ${paginated.startIndex + 1}-${paginated.endIndex} of ${entries.length}.`,
    );
    for (const entry of paginated.items) {
      if (entry.kind === 'code') {
        const bp = entry.breakpoint;
        response.appendResponseLine(`- ID: ${bp.breakpointId}`);
        if (bp.url) {
          response.appendResponseLine(`  URL: ${bp.url}`);
        } else if (bp.scriptId) {
          response.appendResponseLine(
            `  Script ID: ${bp.scriptId} (inline/eval, not restorable)`,
          );
        }
        response.appendResponseLine(
          `  Line: ${bp.lineNumber + 1}, Column: ${bp.columnNumber}`,
        );
        if (bp.condition) {
          response.appendResponseLine(`  Condition: ${bp.condition}`);
        }
        if (bp.locations.length > 0) {
          response.appendResponseLine(`  Locations: ${bp.locations.length}`);
        }
        response.appendResponseLine('');
      } else {
        response.appendResponseLine(`- XHR URL contains: ${entry.url}`);
      }
    }
    if (pagination.hasNextPage) {
      response.appendResponseLine(
        `Next page: pageIdx=${pagination.pageIdx + 1}`,
      );
    }
    response.setStructuredContent({
      breakpoints: paginated.items.map(entry =>
        entry.kind === 'code'
          ? {
              kind: 'code',
              breakpointId: entry.breakpoint.breakpointId,
              url: entry.breakpoint.url || null,
              scriptId: entry.breakpoint.scriptId ?? null,
              lineNumber: entry.breakpoint.lineNumber + 1,
              columnNumber: entry.breakpoint.columnNumber,
              condition: entry.breakpoint.condition ?? null,
              restorable: Boolean(entry.breakpoint.url),
            }
          : {kind: 'xhr', url: entry.url},
      ),
      pagination,
    });
  },
});

/**
 * Set a code breakpoint by exact URL location, debugger scriptId location
 * (for inline/eval/VM scripts), or exact source text match.
 */
export const setBreakpoint = defineTool({
  name: 'set_breakpoint',
  description:
    'Sets a code breakpoint in the selected debugger context using exactly one locator mode: (1) url + lineNumber (+ columnNumber) for a restorable URL-backed breakpoint, (2) scriptId + lineNumber (+ columnNumber) for an inline/eval/VM script (does not survive navigation), or (3) text (+ optional urlFilter, occurrence) matched case-sensitively in loaded scripts. Lines are 1-based; columns are 0-based.',
  annotations: {
    title: 'Set Breakpoint',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: false,
  },
  capabilities: ['debugger'],
  outputSchema: createToolOutputSchema({
    breakpointId: zod.string(),
    url: zod.string().nullable(),
    scriptId: zod.string().nullable(),
    lineNumber: zod.number().int(),
    columnNumber: zod.number().int(),
    condition: zod.string().nullable(),
    restorable: zod.boolean(),
  }),
  schema: {
    url: zod
      .string()
      .min(1)
      .optional()
      .describe(
        'Exact script URL for a restorable URL-backed breakpoint. Requires lineNumber. Mutually exclusive with scriptId, text, urlFilter, and occurrence.',
      ),
    scriptId: zod
      .string()
      .min(1)
      .optional()
      .describe(
        'Debugger-context script ID (supports inline/eval/VM scripts; invalidated on navigation). Requires lineNumber. Mutually exclusive with url, text, urlFilter, and occurrence.',
      ),
    lineNumber: zod
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        'One-based line number. Required with url or scriptId; invalid with text.',
      ),
    columnNumber: zod
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'Zero-based column number (default: 0 in url/scriptId mode). Invalid with text.',
      ),
    text: zod
      .string()
      .min(1)
      .optional()
      .describe(
        'Exact case-sensitive source text to locate and break on. Mutually exclusive with url, scriptId, lineNumber, and columnNumber.',
      ),
    urlFilter: zod
      .string()
      .optional()
      .describe(
        'Case-insensitive URL substring limiting candidate scripts in text mode. Invalid unless text is provided.',
      ),
    occurrence: zod
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        'One-based match occurrence in text mode (default: 1). Invalid unless text is provided.',
      ),
    condition: zod
      .string()
      .optional()
      .describe(
        'Optional synchronous JS expression evaluated at the breakpoint; pauses only when truthy.',
      ),
  },
  handler: async (request, response, context) => {
    const debugger_ = context.debuggerContext;
    requireDebuggerEnabled(debugger_);

    const {
      url,
      scriptId,
      lineNumber,
      columnNumber,
      text,
      urlFilter,
      occurrence,
      condition,
    } = request.params;

    const locatorCount =
      Number(url !== undefined) +
      Number(scriptId !== undefined) +
      Number(text !== undefined);
    if (locatorCount !== 1) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'Provide exactly one locator mode: url (+ lineNumber), scriptId (+ lineNumber), or text.',
      );
    }

    if (url !== undefined || scriptId !== undefined) {
      if (lineNumber === undefined) {
        throw new ToolError(
          'INVALID_ARGUMENT',
          'lineNumber is required when url or scriptId is provided.',
        );
      }
      if (urlFilter !== undefined || occurrence !== undefined) {
        throw new ToolError(
          'INVALID_ARGUMENT',
          'urlFilter and occurrence are only valid in text mode.',
        );
      }
    } else if (lineNumber !== undefined || columnNumber !== undefined) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'lineNumber and columnNumber cannot be combined with text.',
      );
    }

    try {
      let breakpointInfo;
      let resolvedUrl: string | null = null;
      let resolvedScriptId: string | null = null;
      let zeroBasedLine: number;
      let zeroBasedCol: number;
      let contextLine: string | undefined;
      let highlightLen = 1;

      if (url !== undefined) {
        zeroBasedLine = lineNumber! - 1;
        zeroBasedCol = columnNumber ?? 0;
        breakpointInfo = await debugger_.setBreakpoint(
          url,
          zeroBasedLine,
          zeroBasedCol,
          condition,
        );
        resolvedUrl = url;
        resolvedScriptId = breakpointInfo.locations[0]?.scriptId ?? null;
        if (resolvedScriptId) {
          try {
            const src = await debugger_.getScriptSource(resolvedScriptId);
            contextLine = src.scriptSource.split('\n')[zeroBasedLine];
          } catch {
            // Optional preview only.
          }
        }
      } else if (scriptId !== undefined) {
        zeroBasedLine = lineNumber! - 1;
        zeroBasedCol = columnNumber ?? 0;
        breakpointInfo = await debugger_.setBreakpointByScriptId(
          scriptId,
          zeroBasedLine,
          zeroBasedCol,
          condition,
        );
        resolvedScriptId = scriptId;
        resolvedUrl = breakpointInfo.url || null;
        zeroBasedLine = breakpointInfo.lineNumber;
        zeroBasedCol = breakpointInfo.columnNumber;
        try {
          const src = await debugger_.getScriptSource(scriptId);
          contextLine = src.scriptSource.split('\n')[zeroBasedLine];
        } catch {
          // Optional preview only.
        }
      } else {
        const searchText = text!;
        highlightLen = searchText.length;
        const targetOccurrence = occurrence ?? 1;
        const searchResult = await debugger_.searchInScripts(searchText, {
          caseSensitive: true,
          isRegex: false,
          urlFilter,
        });

        let matches = searchResult.matches;
        if (urlFilter) {
          const lowerFilter = urlFilter.toLowerCase();
          matches = matches.filter(
            m => m.url && m.url.toLowerCase().includes(lowerFilter),
          );
          if (matches.length === 0) {
            throw new ToolError(
              'NOT_FOUND',
              `"${searchText}" was not found in scripts matching "${urlFilter}".`,
            );
          }
        } else if (matches.length === 0) {
          throw new ToolError(
            'NOT_FOUND',
            `"${searchText}" was not found in any loaded script.`,
          );
        }

        if (targetOccurrence > matches.length) {
          throw new ToolError(
            'INVALID_ARGUMENT',
            `Only ${matches.length} occurrence(s) found, but occurrence ${targetOccurrence} was requested.`,
          );
        }

        const match = matches[targetOccurrence - 1];
        const script = debugger_.getScriptById(match.scriptId);
        const matchUrl = script?.url || match.url || '';
        const src = await debugger_.getScriptSource(match.scriptId);
        const lines = src.scriptSource.split('\n');
        zeroBasedLine = match.lineNumber;
        zeroBasedCol = 0;
        if (zeroBasedLine < lines.length) {
          contextLine = lines[zeroBasedLine];
          const colPos = contextLine.indexOf(searchText);
          if (colPos >= 0) {
            zeroBasedCol = colPos;
          }
        }

        if (matchUrl) {
          breakpointInfo = await debugger_.setBreakpoint(
            matchUrl,
            zeroBasedLine,
            zeroBasedCol,
            condition,
          );
          resolvedUrl = matchUrl;
          resolvedScriptId = match.scriptId;
        } else {
          breakpointInfo = await debugger_.setBreakpointByScriptId(
            match.scriptId,
            zeroBasedLine,
            zeroBasedCol,
            condition,
          );
          resolvedUrl = null;
          resolvedScriptId = match.scriptId;
          zeroBasedLine = breakpointInfo.lineNumber;
          zeroBasedCol = breakpointInfo.columnNumber;
        }
      }

      const restorable = Boolean(resolvedUrl);
      response.appendResponseLine('Breakpoint set:');
      response.appendResponseLine(`- ID: ${breakpointInfo.breakpointId}`);
      if (resolvedUrl) {
        response.appendResponseLine(`- URL: ${resolvedUrl}`);
      } else if (resolvedScriptId) {
        response.appendResponseLine(
          `- Script ID: ${resolvedScriptId} (inline/eval; does not survive navigation)`,
        );
      }
      response.appendResponseLine(
        `- Line: ${zeroBasedLine + 1}, Column: ${zeroBasedCol}`,
      );
      if (condition) {
        response.appendResponseLine(`- Condition: ${condition}`);
      }

      if (contextLine !== undefined) {
        const contextStart = Math.max(0, zeroBasedCol - 50);
        const contextEnd = Math.min(
          contextLine.length,
          zeroBasedCol + highlightLen + 50,
        );
        const preview = contextLine.substring(contextStart, contextEnd);
        const prefix = contextStart > 0 ? '...' : '';
        const suffix = contextEnd < contextLine.length ? '...' : '';
        response.appendResponseLine('');
        response.appendResponseLine('Context:');
        response.appendResponseLine('```javascript');
        response.appendResponseLine(`${prefix}${preview}${suffix}`);
        response.appendResponseLine('```');
      }

      response.setStructuredContent({
        breakpointId: breakpointInfo.breakpointId,
        url: resolvedUrl,
        scriptId: resolvedScriptId,
        lineNumber: zeroBasedLine + 1,
        columnNumber: zeroBasedCol,
        condition: condition ?? null,
        restorable,
      });
    } catch (error) {
      throwToolFailure('CDP_ERROR', 'Failed to set breakpoint', error);
    }
  },
});

/**
 * Set XHR/Fetch breakpoint.
 */
export const breakOnXhr = defineTool({
  name: 'break_on_xhr',
  description:
    'Sets a URL-substring breakpoint for a future XHR/Fetch when runtime request arguments, local variables, or payload construction must be inspected. For an already captured request, call get_request_initiator first because it is non-pausing; use this only when that evidence is insufficient. Set it before reproducing the user action—it does not inspect past traffic—then call get_paused_info/evaluate_script and finally step or resume. The URL pattern identifies this breakpoint for list_breakpoints and remove_breakpoint(action="remove_xhr").',
  annotations: {
    title: 'Break on XHR',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: false,
  },
  capabilities: ['debugger'],
  outputSchema: createToolOutputSchema({
    kind: zod.literal('xhr'),
    urlPattern: zod.string(),
  }),
  schema: {
    url: zod
      .string()
      .describe(
        'Case-sensitive URL substring matched against future XHR/Fetch requests. Prefer a narrow endpoint path from list_network_requests; retain the exact string to remove the breakpoint later.',
      ),
  },
  handler: async (request, response, context) => {
    const debugger_ = context.debuggerContext;

    requireDebuggerEnabled(debugger_);

    const {url} = request.params;
    const client = debugger_.getClient();

    if (!client) {
      throw new ToolError(
        'PRECONDITION_FAILED',
        'Debugger client not available.',
      );
    }

    try {
      await debugger_.setXHRBreakpoint(url);
      response.appendResponseLine(
        `XHR breakpoint set for URLs containing: "${url}"`,
      );
      response.appendResponseLine(
        'Debugger will pause when a matching XHR/Fetch request is made.',
      );
      response.setStructuredContent({kind: 'xhr', urlPattern: url});
    } catch (error) {
      throwToolFailure('CDP_ERROR', 'Failed to set XHR breakpoint', error);
    }
  },
});
