/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {DomFrameScope} from '../DebuggerContext.js';
import {
  assertCompleteSearchForMutation,
  buildScriptLineIndex,
  buildSearchLineIndex,
  documentToScriptLocation,
  findAllLiteralOccurrencesInLine,
  getRawLineAt,
  offsetToScriptLocation,
  scriptToDocumentLocation,
  type ScriptLineIndex,
} from '../domains/sources/sourceCoordinates.js';
import type {Frame} from '../third_party/index.js';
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

const REMOVE_ACTIONS = [
  'remove_code',
  'remove_xhr',
  'remove_event',
  'remove_dom',
  'remove_all',
] as const;

const DOM_BREAKPOINT_TYPES = [
  'subtree-modified',
  'attribute-modified',
  'node-removed',
] as const;

const EXCEPTION_PAUSE_STATES = ['none', 'uncaught', 'all'] as const;

/**
 * Remove breakpoint(s). Supports removing a single code/DOM breakpoint by ID,
 * a single XHR breakpoint by URL, a single event breakpoint by eventName,
 * or all breakpoints (plus resetting pause-on-exceptions) at once.
 */
export const removeBreakpoint = defineTool({
  name: 'remove_breakpoint',
  description:
    'Removes one code breakpoint (action="remove_code" + breakpointId), one XHR breakpoint (action="remove_xhr" + url), one event listener breakpoint (action="remove_event" + eventName [+ targetName]), one DOM breakpoint (action="remove_dom" + breakpointId), or all MCP-managed breakpoints and exception pause state (action="remove_all"). Does not resume paused execution.',
  annotations: {
    title: 'Remove Breakpoint',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
  },
  capabilities: ['debugger'],
  outputSchema: createToolOutputSchema({
    action: zod.enum(REMOVE_ACTIONS),
    removed: zod.record(zod.string(), zod.unknown()),
  }),
  schema: {
    action: zod
      .enum(REMOVE_ACTIONS)
      .describe(
        'Removal mode: remove_code (breakpointId), remove_xhr (url), remove_event (eventName + optional targetName), remove_dom (breakpointId), or remove_all.',
      ),
    breakpointId: zod
      .string()
      .optional()
      .describe(
        'Code or DOM breakpoint ID from set_breakpoint, break_on_dom, or list_breakpoints. Valid only with action="remove_code" or action="remove_dom".',
      ),
    url: zod
      .string()
      .optional()
      .describe(
        'Exact URL substring pattern passed to break_on_xhr (may be empty string if set with ""). Valid only with action="remove_xhr".',
      ),
    eventName: zod
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        'Exact event name passed to break_on_event. Valid only with action="remove_event".',
      ),
    targetName: zod
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        'Optional EventTarget interface name passed to break_on_event. Valid only with action="remove_event".',
      ),
  },
  handler: async (request, response, context) => {
    const debugger_ = context.debuggerContext;

    requireDebuggerEnabled(debugger_);

    const {action, breakpointId, url, eventName, targetName} = request.params;

    try {
      if (action === 'remove_code') {
        if (!breakpointId) {
          throw new ToolError(
            'INVALID_ARGUMENT',
            'action=remove_code requires breakpointId.',
          );
        }
        if (
          url !== undefined ||
          eventName !== undefined ||
          targetName !== undefined
        ) {
          throw new ToolError(
            'INVALID_ARGUMENT',
            'url, eventName, and targetName are not valid with action=remove_code.',
          );
        }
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
        if (
          breakpointId !== undefined ||
          eventName !== undefined ||
          targetName !== undefined
        ) {
          throw new ToolError(
            'INVALID_ARGUMENT',
            'breakpointId, eventName, and targetName are not valid with action=remove_xhr.',
          );
        }
        await debugger_.removeXHRBreakpoint(url);
        response.appendResponseLine(`XHR breakpoint for "${url}" removed.`);
        response.setStructuredContent({
          action,
          removed: {kind: 'xhr', url},
        });
      } else if (action === 'remove_event') {
        if (!eventName) {
          throw new ToolError(
            'INVALID_ARGUMENT',
            'action=remove_event requires eventName.',
          );
        }
        if (breakpointId !== undefined || url !== undefined) {
          throw new ToolError(
            'INVALID_ARGUMENT',
            'breakpointId and url are not valid with action=remove_event.',
          );
        }
        await debugger_.removeEventListenerBreakpoint(eventName, targetName);
        const label = targetName ? `${eventName} (${targetName})` : eventName;
        response.appendResponseLine(`Event breakpoint "${label}" removed.`);
        response.setStructuredContent({
          action,
          removed: {kind: 'event', eventName, targetName: targetName ?? null},
        });
      } else if (action === 'remove_dom') {
        if (!breakpointId) {
          throw new ToolError(
            'INVALID_ARGUMENT',
            'action=remove_dom requires breakpointId.',
          );
        }
        if (
          url !== undefined ||
          eventName !== undefined ||
          targetName !== undefined
        ) {
          throw new ToolError(
            'INVALID_ARGUMENT',
            'url, eventName, and targetName are not valid with action=remove_dom.',
          );
        }
        const removed = await debugger_.removeDOMBreakpoint(breakpointId);
        response.appendResponseLine(
          `DOM breakpoint ${removed.id} (${removed.type} on ${removed.selector}) removed.`,
        );
        response.setStructuredContent({
          action,
          removed: {
            kind: 'dom',
            breakpointId: removed.id,
            selector: removed.selector,
            type: removed.type,
          },
        });
      } else {
        if (
          breakpointId !== undefined ||
          url !== undefined ||
          eventName !== undefined ||
          targetName !== undefined
        ) {
          throw new ToolError(
            'INVALID_ARGUMENT',
            'action=remove_all does not accept breakpointId, url, eventName, or targetName.',
          );
        }
        if (typeof debugger_.pruneStaleDOMBreakpoints === 'function') {
          await debugger_.pruneStaleDOMBreakpoints();
        }
        const codeCount = debugger_.getBreakpoints().length;
        const xhrCount = debugger_.getXHRBreakpoints().length;
        const eventCount = debugger_.getEventListenerBreakpoints().length;
        const domCount = debugger_.getDOMBreakpoints().length;
        const exceptionState = debugger_.getPauseOnExceptions();
        if (
          codeCount === 0 &&
          xhrCount === 0 &&
          eventCount === 0 &&
          domCount === 0 &&
          exceptionState === 'none'
        ) {
          response.appendResponseLine('No active breakpoints to remove.');
          response.setStructuredContent({
            action,
            removed: {
              codeCount: 0,
              xhrCount: 0,
              eventCount: 0,
              domCount: 0,
              resetExceptions: false,
            },
          });
          return;
        }
        const result = await debugger_.removeAllBreakpoints();
        if (
          result.failedCode.length ||
          result.failedXHR.length ||
          result.failedEvent.length ||
          result.failedDOM.length
        ) {
          throw new ToolError(
            'CDP_ERROR',
            `Breakpoint removal was partial: failed ${result.failedCode.length} code, ${result.failedXHR.length} XHR, ${result.failedEvent.length} event, ${result.failedDOM.length} DOM.`,
            {retryable: true},
          );
        }
        const parts: string[] = [];
        if (result.removedCode > 0) parts.push(`${result.removedCode} code`);
        if (result.removedXHR > 0) parts.push(`${result.removedXHR} XHR`);
        if (result.removedEvent > 0) parts.push(`${result.removedEvent} event`);
        if (result.removedDOM > 0) parts.push(`${result.removedDOM} DOM`);
        if (result.resetExceptions) parts.push('pauseOnExceptions reset');
        response.appendResponseLine(
          `Removed ${parts.join(' + ')} breakpoint(s).`,
        );
        response.setStructuredContent({
          action,
          removed: {
            codeCount: result.removedCode,
            xhrCount: result.removedXHR,
            eventCount: result.removedEvent,
            domCount: result.removedDOM,
            resetExceptions: result.resetExceptions,
          },
        });
      }

      if (debugger_.isPaused()) {
        response.appendResponseLine('Execution remains paused.');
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
    'Lists active code, XHR/Fetch, event listener, and DOM breakpoints plus current pauseOnExceptions state managed by this MCP session (1-based line, 0-based column). Read-only. URL, XHR, event, and exception settings are restored across navigation when possible; scriptId-only and DOM breakpoints are not.',
  annotations: {
    title: 'List Breakpoints',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: true,
  },
  capabilities: ['debugger'],
  outputSchema: createToolOutputSchema({
    pauseOnExceptions: zod.enum(EXCEPTION_PAUSE_STATES),
    breakpoints: zod.array(zod.record(zod.string(), zod.unknown())),
    pagination: PAGINATION_OUTPUT_SCHEMA,
  }),
  schema: paginationSchema,
  handler: async (request, response, context) => {
    const debugger_ = context.debuggerContext;

    requireDebuggerEnabled(debugger_);

    if (typeof debugger_.pruneStaleDOMBreakpoints === 'function') {
      await debugger_.pruneStaleDOMBreakpoints();
    }

    const breakpoints = debugger_.getBreakpoints();
    const xhrBreakpoints = debugger_.getXHRBreakpoints();
    const eventBreakpoints = debugger_.getEventListenerBreakpoints();
    const domBreakpoints = debugger_.getDOMBreakpoints();
    const pauseOnExceptions = debugger_.getPauseOnExceptions();
    const entries = [
      ...breakpoints.map(breakpoint => ({
        kind: 'code' as const,
        breakpoint,
      })),
      ...xhrBreakpoints.map(url => ({kind: 'xhr' as const, url})),
      ...eventBreakpoints.map(event => ({kind: 'event' as const, event})),
      ...domBreakpoints.map(dom => ({kind: 'dom' as const, dom})),
    ];

    const paginated = paginateOrThrow(entries, {
      pageSize: request.params.pageSize,
      pageIdx: request.params.pageIdx,
    });
    const pagination = paginated.meta;

    response.appendResponseLine(`Pause on exceptions: ${pauseOnExceptions}`);

    if (entries.length === 0) {
      response.appendResponseLine('No active breakpoints.');
      response.setSummary?.(
        pauseOnExceptions === 'none'
          ? '0 breakpoints'
          : `0 breakpoints, pause on ${pauseOnExceptions} exceptions`,
      );
      response.setStructuredContent({
        pauseOnExceptions,
        breakpoints: [],
        pagination,
      });
      return;
    }

    const summaryParts = [
      `${entries.length} ${entries.length === 1 ? 'breakpoint' : 'breakpoints'}`,
    ];
    if (breakpoints.length > 0) summaryParts.push(`${breakpoints.length} code`);
    if (xhrBreakpoints.length > 0)
      summaryParts.push(`${xhrBreakpoints.length} XHR`);
    if (eventBreakpoints.length > 0)
      summaryParts.push(`${eventBreakpoints.length} event`);
    if (domBreakpoints.length > 0)
      summaryParts.push(`${domBreakpoints.length} DOM`);
    if (pauseOnExceptions !== 'none') {
      summaryParts.push(`pause on ${pauseOnExceptions} exceptions`);
    }
    response.setSummary?.(summaryParts.join(', '));

    response.appendResponseLine(
      `Active breakpoints (${breakpoints.length} code, ${xhrBreakpoints.length} XHR/Fetch, ${eventBreakpoints.length} event, ${domBreakpoints.length} DOM):\n`,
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
      } else if (entry.kind === 'xhr') {
        response.appendResponseLine(`- XHR URL contains: ${entry.url}`);
      } else if (entry.kind === 'event') {
        const target = entry.event.targetName
          ? ` (target: ${entry.event.targetName})`
          : '';
        response.appendResponseLine(
          `- Event listener: ${entry.event.eventName}${target}`,
        );
      } else {
        response.appendResponseLine(
          `- DOM ID: ${entry.dom.id} (${entry.dom.type} on ${entry.dom.selector}[${entry.dom.index}], not restorable)`,
        );
      }
    }
    if (pagination.hasNextPage) {
      response.appendResponseLine(
        `Next page: pageIdx=${pagination.pageIdx + 1}`,
      );
    }
    response.setStructuredContent({
      pauseOnExceptions,
      breakpoints: paginated.items.map(entry => {
        if (entry.kind === 'code') {
          return {
            kind: 'code',
            breakpointId: entry.breakpoint.breakpointId,
            url: entry.breakpoint.url || null,
            scriptId: entry.breakpoint.scriptId ?? null,
            lineNumber: entry.breakpoint.lineNumber + 1,
            columnNumber: entry.breakpoint.columnNumber,
            condition: entry.breakpoint.condition ?? null,
            restorable:
              entry.breakpoint.restorable !== false &&
              Boolean(entry.breakpoint.url),
          };
        }
        if (entry.kind === 'xhr') {
          return {kind: 'xhr', url: entry.url, restorable: true};
        }
        if (entry.kind === 'event') {
          return {
            kind: 'event',
            eventName: entry.event.eventName,
            targetName: entry.event.targetName ?? null,
            restorable: true,
          };
        }
        return {
          kind: 'dom',
          breakpointId: entry.dom.id,
          selector: entry.dom.selector,
          index: entry.dom.index,
          type: entry.dom.type,
          restorable: false,
        };
      }),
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
      let contextCol = 0;
      let highlightLen = 1;

      const readContextForDocLocation = async (
        targetScriptId: string,
        docLine: number,
        docCol: number,
      ): Promise<{line?: string; col: number}> => {
        try {
          const scriptOrigin =
            typeof debugger_.getScriptById === 'function'
              ? debugger_.getScriptById(targetScriptId)
              : undefined;
          const localLoc = documentToScriptLocation(scriptOrigin, {
            lineNumber: docLine,
            columnNumber: docCol,
          });
          const src = await debugger_.getScriptSource(targetScriptId);
          const line = getRawLineAt(
            buildScriptLineIndex(src.scriptSource),
            localLoc.lineNumber,
          );
          return {line, col: localLoc.columnNumber};
        } catch {
          return {col: docCol};
        }
      };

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
          const actualLoc = breakpointInfo.locations[0];
          const ctx = await readContextForDocLocation(
            resolvedScriptId,
            actualLoc?.lineNumber ?? zeroBasedLine,
            actualLoc?.columnNumber ?? zeroBasedCol,
          );
          contextLine = ctx.line;
          contextCol = ctx.col;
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
        const ctx = await readContextForDocLocation(
          scriptId,
          zeroBasedLine,
          zeroBasedCol,
        );
        contextLine = ctx.line;
        contextCol = ctx.col;
      } else {
        const searchText = text!;
        highlightLen = searchText.length;
        const targetOccurrence = occurrence ?? 1;
        const searchResult = await debugger_.searchInScripts(searchText, {
          caseSensitive: true,
          isRegex: false,
          urlFilter,
        });
        assertCompleteSearchForMutation(
          searchResult.searchedScripts ?? 0,
          searchResult.failedScripts ?? 0,
        );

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

        const lineMatches = matches;
        // Debugger.searchInContent emits at most one entry per line even when
        // searchText appears multiple times on the same line (common in
        // minified bundles). Expand every occurrence on each matched line so
        // occurrence=2..N targets exact columns.
        const sourceCache = new Map<
          string,
          {searchIndex: ScriptLineIndex; esIndex: ScriptLineIndex}
        >();
        const occurrences: Array<{
          scriptId: string;
          url: string;
          lineNumber: number;
          columnNumber: number;
          lineText: string;
        }> = [];
        for (const lineMatch of lineMatches) {
          let indices = sourceCache.get(lineMatch.scriptId);
          if (!indices) {
            const src = await debugger_.getScriptSource(lineMatch.scriptId);
            indices = {
              searchIndex: buildSearchLineIndex(src.scriptSource),
              esIndex: buildScriptLineIndex(src.scriptSource),
            };
            sourceCache.set(lineMatch.scriptId, indices);
          }
          const searchLine = getRawLineAt(
            indices.searchIndex,
            lineMatch.lineNumber,
          );
          let lineText = searchLine ?? lineMatch.lineContent;
          let cols = findAllLiteralOccurrencesInLine(lineText, searchText);
          let usedSourceLine = searchLine !== undefined;
          if (cols.length === 0 && usedSourceLine) {
            const fallbackCols = findAllLiteralOccurrencesInLine(
              lineMatch.lineContent,
              searchText,
            );
            if (fallbackCols.length > 0) {
              lineText = lineMatch.lineContent;
              cols = fallbackCols;
              usedSourceLine = false;
            }
          }
          if (cols.length > 0) {
            for (const col of cols) {
              if (usedSourceLine) {
                const offset =
                  indices.searchIndex.lineStarts[lineMatch.lineNumber] + col;
                const esLoc = offsetToScriptLocation(indices.esIndex, offset);
                occurrences.push({
                  scriptId: lineMatch.scriptId,
                  url: lineMatch.url,
                  lineNumber: esLoc.lineNumber,
                  columnNumber: esLoc.columnNumber,
                  lineText:
                    getRawLineAt(indices.esIndex, esLoc.lineNumber) ?? lineText,
                });
              } else {
                occurrences.push({
                  scriptId: lineMatch.scriptId,
                  url: lineMatch.url,
                  lineNumber: lineMatch.lineNumber,
                  columnNumber: col,
                  lineText,
                });
              }
            }
          } else {
            occurrences.push({
              scriptId: lineMatch.scriptId,
              url: lineMatch.url,
              lineNumber: lineMatch.lineNumber,
              columnNumber: 0,
              lineText,
            });
          }
        }

        if (targetOccurrence > occurrences.length) {
          throw new ToolError(
            'INVALID_ARGUMENT',
            `Only ${occurrences.length} occurrence(s) found, but occurrence ${targetOccurrence} was requested.`,
          );
        }

        const match = occurrences[targetOccurrence - 1];
        const script =
          typeof debugger_.getScriptById === 'function'
            ? debugger_.getScriptById(match.scriptId)
            : undefined;
        const matchUrl = script?.url || match.url || '';
        const docLoc = scriptToDocumentLocation(script, {
          lineNumber: match.lineNumber,
          columnNumber: match.columnNumber,
        });
        zeroBasedLine = docLoc.lineNumber;
        zeroBasedCol = docLoc.columnNumber;
        contextLine = match.lineText;
        contextCol = match.columnNumber;

        // Named dynamic scripts can acquire a URL twin even after this lookup.
        if (
          matchUrl &&
          !script?.hasSourceURL &&
          debugger_.getScriptsByUrl(matchUrl).length === 1
        ) {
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
          resolvedUrl = matchUrl || null;
          resolvedScriptId = match.scriptId;
          zeroBasedLine = breakpointInfo.lineNumber;
          zeroBasedCol = breakpointInfo.columnNumber;
          const localAfterSnap = documentToScriptLocation(script, {
            lineNumber: zeroBasedLine,
            columnNumber: zeroBasedCol,
          });
          contextCol = localAfterSnap.columnNumber;
        }
      }

      const restorable =
        breakpointInfo.restorable !== false && Boolean(resolvedUrl);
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
        const contextStart = Math.max(0, contextCol - 50);
        const contextEnd = Math.min(
          contextLine.length,
          contextCol + highlightLen + 50,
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
    'Sets a CDP DOMDebugger XHR/Fetch breakpoint matching future requests whose URL contains the case-sensitive substring url (empty string matches all XHR/Fetch). Not retroactive; restored across navigation when possible.',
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
        'Case-sensitive URL substring matched against future XHR/Fetch requests (empty string matches all).',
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

/**
 * Configure pause-on-exceptions mode in the debugger.
 */
export const setPauseOnExceptions = defineTool({
  name: 'set_pause_on_exceptions',
  description:
    'Configures V8 Debugger.setPauseOnExceptions on the selected debugger context: "none" (disabled), "uncaught" (uncaught exceptions only), or "all" (both caught and uncaught). Restored across navigation when possible.',
  annotations: {
    title: 'Set Pause on Exceptions',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: false,
    idempotentHint: true,
  },
  capabilities: ['debugger'],
  outputSchema: createToolOutputSchema({
    state: zod.enum(EXCEPTION_PAUSE_STATES),
  }),
  schema: {
    state: zod
      .enum(EXCEPTION_PAUSE_STATES)
      .describe(
        'Exception pause mode: "none", "uncaught", or "all" (includes caught exceptions).',
      ),
  },
  handler: async (request, response, context) => {
    const debugger_ = context.debuggerContext;
    requireDebuggerEnabled(debugger_);

    try {
      await debugger_.setPauseOnExceptions(request.params.state);
      response.appendResponseLine(
        `Pause on exceptions set to "${request.params.state}".`,
      );
      response.setStructuredContent({state: request.params.state});
    } catch (error) {
      throwToolFailure(
        'CDP_ERROR',
        'Failed to set pause-on-exceptions state',
        error,
      );
    }
  },
});

/**
 * Set a DOM event listener breakpoint.
 */
export const breakOnEvent = defineTool({
  name: 'break_on_event',
  description:
    'Sets a CDP DOMDebugger event listener breakpoint matching future DOM/Web API events (e.g. "click", "submit", "keydown", "message"). Not retroactive; restored across navigation when possible.',
  annotations: {
    title: 'Break on Event',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: false,
  },
  capabilities: ['debugger'],
  outputSchema: createToolOutputSchema({
    kind: zod.literal('event'),
    eventName: zod.string(),
    targetName: zod.string().nullable(),
    restorable: zod.literal(true),
  }),
  schema: {
    eventName: zod
      .string()
      .trim()
      .min(1)
      .describe(
        'Exact DOM/Web API event name (e.g. "click", "submit", "keydown", "input", "message").',
      ),
    targetName: zod
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        'Optional EventTarget interface name filter (e.g. "WebSocket", "XMLHttpRequest", "Window", "*").',
      ),
  },
  handler: async (request, response, context) => {
    const debugger_ = context.debuggerContext;
    requireDebuggerEnabled(debugger_);

    const {eventName, targetName} = request.params;
    try {
      await debugger_.setEventListenerBreakpoint(eventName, targetName);
      const targetSuffix = targetName ? ` (target: ${targetName})` : '';
      response.appendResponseLine(
        `Event listener breakpoint set for "${eventName}"${targetSuffix}.`,
      );
      response.setStructuredContent({
        kind: 'event',
        eventName,
        targetName: targetName ?? null,
        restorable: true,
      });
    } catch (error) {
      throwToolFailure(
        'CDP_ERROR',
        'Failed to set event listener breakpoint',
        error,
      );
    }
  },
});

function buildDomFrameScope(
  mainFrame: Frame,
  selectedFrame: Frame,
  isOwnCdpTarget: boolean,
): DomFrameScope | undefined {
  if (selectedFrame === mainFrame) {
    return undefined;
  }
  const childPath: number[] = [];
  let cursor: Frame | null = selectedFrame;
  while (cursor && cursor !== mainFrame) {
    const parent: Frame | null = cursor.parentFrame();
    if (!parent) {
      break;
    }
    const idx = parent.childFrames().indexOf(cursor);
    if (idx < 0) {
      childPath.length = 0;
      break;
    }
    childPath.unshift(idx);
    cursor = parent;
  }
  return {
    url: selectedFrame.url(),
    name: selectedFrame.name(),
    childPath,
    isOwnCdpTarget,
    frameRef: selectedFrame,
  };
}

/**
 * Set a DOM mutation breakpoint on one verified element.
 */
export const breakOnDom = defineTool({
  name: 'break_on_dom',
  description:
    'Sets a CDP DOMDebugger mutation breakpoint on a single element matching selector in the current debugger document ("subtree-modified", "attribute-modified", or "node-removed"). Fails with CONFLICT on multiple matches unless index is explicit. Bound to the current DOM node and invalidated on navigation (restorable=false).',
  annotations: {
    title: 'Break on DOM Mutation',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: false,
  },
  capabilities: ['debugger'],
  outputSchema: createToolOutputSchema({
    kind: zod.literal('dom'),
    breakpointId: zod.string(),
    selector: zod.string(),
    index: zod.number().int(),
    matchedCount: zod.number().int(),
    type: zod.enum(DOM_BREAKPOINT_TYPES),
    restorable: zod.literal(false),
  }),
  schema: {
    selector: zod
      .string()
      .trim()
      .min(1)
      .describe('CSS selector in the current debugger document.'),
    type: zod
      .enum(DOM_BREAKPOINT_TYPES)
      .describe(
        'DOM mutation type: "subtree-modified", "attribute-modified", or "node-removed".',
      ),
    index: zod
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'Zero-based match index. Required when selector matches more than one element.',
      ),
  },
  handler: async (request, response, context) => {
    const debugger_ = context.debuggerContext;
    requireDebuggerEnabled(debugger_);

    const {selector, type, index} = request.params;
    const page = context.getSelectedPage();
    const frame = context.getSelectedFrame();
    const isOwnCdpTarget = context.isSelectedFrameOwnCdpTarget?.() ?? false;
    const frameScope = buildDomFrameScope(
      page.mainFrame(),
      frame,
      isOwnCdpTarget,
    );
    try {
      const {breakpoint, matchedCount} = await debugger_.setDOMBreakpoint(
        selector,
        type,
        index,
        frameScope,
      );
      response.appendResponseLine(
        `DOM breakpoint ${breakpoint.id} set (${type} on ${selector}[${breakpoint.index}]; does not survive navigation).`,
      );
      response.setStructuredContent({
        kind: 'dom',
        breakpointId: breakpoint.id,
        selector: breakpoint.selector,
        index: breakpoint.index,
        matchedCount,
        type: breakpoint.type,
        restorable: false,
      });
    } catch (error) {
      throwToolFailure('CDP_ERROR', 'Failed to set DOM breakpoint', error);
    }
  },
});
