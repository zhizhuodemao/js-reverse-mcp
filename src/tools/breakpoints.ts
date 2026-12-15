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
        response.appendResponseLine(`  URL: ${bp.url}`);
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
              url: entry.breakpoint.url,
              lineNumber: entry.breakpoint.lineNumber + 1,
              columnNumber: entry.breakpoint.columnNumber,
              condition: entry.breakpoint.condition ?? null,
            }
          : {kind: 'xhr', url: entry.url},
      ),
      pagination,
    });
  },
});

/**
 * Set a breakpoint on specific code text (function name, statement, etc.)
 * Combines search + locate + set breakpoint in one step.
 */
export const setBreakpointOnText = defineTool({
  name: 'set_breakpoint_on_text',
  description:
    'Sets a restorable URL-backed breakpoint when distinctive code text is known and its runtime values must be observed. Call it directly when the user already supplies precise text plus any URL/occurrence disambiguation; use search_in_sources/get_script_source first only when the location is unknown or ambiguous. For an API with no known code location, start with list_network_requests and get_request_initiator or use break_on_xhr. On a hit, call get_paused_info, optionally evaluate_script, then step or resume. Returns the current breakpointId for remove_breakpoint; list breakpoints again after a rebuilt debugger session, and note that unnamed inline/eval scripts cannot use this URL breakpoint.',
  annotations: {
    title: 'Set Breakpoint on Text',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: false,
  },
  capabilities: ['debugger'],
  outputSchema: createToolOutputSchema({
    breakpointId: zod.string(),
    url: zod.string(),
    lineNumber: zod.number().int(),
    columnNumber: zod.number().int(),
    condition: zod.string().nullable(),
  }),
  schema: {
    text: zod
      .string()
      .describe(
        'Exact case-sensitive source text used to locate the breakpoint, such as a distinctive function declaration, call, or statement. Prefer a snippet confirmed by search_in_sources and avoid common tokens.',
      ),
    urlFilter: zod
      .string()
      .optional()
      .describe(
        'Case-insensitive URL substring that limits candidate scripts. Use the URL from search_in_sources/get_script_source to avoid the same text in unrelated bundles.',
      ),
    occurrence: zod
      .number()
      .int()
      .positive()
      .optional()
      .default(1)
      .describe(
        'One-based occurrence among matching loaded-source results (default: 1). Use only after reviewing multiple search matches; urlFilter is usually the more stable disambiguator.',
      ),
    condition: zod
      .string()
      .optional()
      .describe(
        'Optional simple synchronous expression evaluated in the future call frame; the breakpoint pauses only when it is true. Use it to reduce repeated hits after the location is precise, never for async work, complex discovery, or side effects.',
      ),
  },
  handler: async (request, response, context) => {
    const debugger_ = context.debuggerContext;

    requireDebuggerEnabled(debugger_);

    const {text, urlFilter, occurrence, condition} = request.params;

    try {
      // Step 1: Search for the text in matching scripts
      const searchResult = await debugger_.searchInScripts(text, {
        caseSensitive: true,
        isRegex: false,
        urlFilter,
      });

      // Apply URL filter defensively in case a custom/mocked searchInScripts
      // ignores urlFilter.
      let matches = searchResult.matches;
      if (urlFilter) {
        const lowerFilter = urlFilter.toLowerCase();
        matches = matches.filter(
          m => m.url && m.url.toLowerCase().includes(lowerFilter),
        );
        if (matches.length === 0) {
          throw new ToolError(
            'NOT_FOUND',
            `"${text}" was not found in scripts matching "${urlFilter}".`,
          );
        }
      } else if (matches.length === 0) {
        throw new ToolError(
          'NOT_FOUND',
          `"${text}" was not found in any loaded script.`,
        );
      }

      // Get the specified occurrence
      if (occurrence > matches.length) {
        throw new ToolError(
          'INVALID_ARGUMENT',
          `Only ${matches.length} occurrence(s) found, but occurrence ${occurrence} was requested.`,
        );
      }

      const match = matches[occurrence - 1];
      const script = debugger_.getScriptById(match.scriptId);
      const url = script?.url || match.url;

      if (!url) {
        throw new ToolError(
          'PRECONDITION_FAILED',
          'Cannot set breakpoint: script has no URL (inline script).',
        );
      }

      // Step 2: Get exact column position by searching in the script source
      const result = await debugger_.getScriptSource(match.scriptId);
      const source = result.scriptSource;
      let columnNumber = 0;

      // For minified files, find exact column
      const lines = source.split('\n');
      if (match.lineNumber < lines.length) {
        const lineContent = lines[match.lineNumber];
        const colPos = lineContent.indexOf(text);
        if (colPos >= 0) {
          columnNumber = colPos;
        }
      }

      // Step 3: Set the breakpoint
      const breakpointInfo = await debugger_.setBreakpoint(
        url,
        match.lineNumber,
        columnNumber,
        condition,
      );

      response.appendResponseLine('Breakpoint set:');
      response.appendResponseLine(`- ID: ${breakpointInfo.breakpointId}`);
      response.appendResponseLine(`- URL: ${url}`);
      response.appendResponseLine(
        `- Line: ${match.lineNumber + 1}, Column: ${columnNumber}`,
      );
      if (condition) {
        response.appendResponseLine(`- Condition: ${condition}`);
      }

      // Show context
      const contextStart = Math.max(0, columnNumber - 50);
      const contextEnd = Math.min(
        lines[match.lineNumber].length,
        columnNumber + text.length + 50,
      );
      const preview = lines[match.lineNumber].substring(
        contextStart,
        contextEnd,
      );
      const prefix = contextStart > 0 ? '...' : '';
      const suffix = contextEnd < lines[match.lineNumber].length ? '...' : '';

      response.appendResponseLine('');
      response.appendResponseLine('Context:');
      response.appendResponseLine('```javascript');
      response.appendResponseLine(`${prefix}${preview}${suffix}`);
      response.appendResponseLine('```');
      response.setStructuredContent({
        breakpointId: breakpointInfo.breakpointId,
        url,
        lineNumber: match.lineNumber + 1,
        columnNumber,
        condition: condition ?? null,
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
