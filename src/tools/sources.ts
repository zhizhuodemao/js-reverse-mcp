/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as prettier from 'prettier';

import {
  assertSearchCoverage,
  buildScriptLineIndex,
  buildSearchLineIndex,
  escapeRegExp,
  findFirstMatchInLine,
  getEffectiveScriptOrigin,
  getRawLineAt,
  offsetToScriptLocation,
  scriptToDocumentLocation,
  type ScriptLineIndex,
} from '../domains/sources/sourceCoordinates.js';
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

const INLINE_SOURCE_LIMIT = 4000;
const DEFAULT_OFFSET_LENGTH = 1000;

/**
 * List all loaded JavaScript scripts in the current page.
 */
export const listScripts = defineTool({
  name: 'list_scripts',
  description:
    'Lists JavaScript scripts currently loaded in the selected debugger context (external, inline, and eval). Read-only. Returned scriptIds expire on navigation or debugger target change.',
  annotations: {
    title: 'List Scripts',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: true,
  },
  capabilities: ['debugger'],
  outputSchema: createToolOutputSchema({
    scripts: zod
      .array(
        zod.object({
          scriptId: zod.string(),
          url: zod.string().nullable(),
          kind: zod.enum(['external', 'inline_or_eval']),
          sourceMapURL: zod.string().nullable(),
          hash: zod.string(),
        }),
      )
      .optional(),
    pagination: PAGINATION_OUTPUT_SCHEMA.optional(),
  }),
  schema: {
    filter: zod
      .string()
      .optional()
      .describe(
        'Case-insensitive URL substring filter. Matches external script URLs only; excludes unnamed inline/eval scripts.',
      ),
    ...paginationSchema,
  },
  handler: async (request, response, context) => {
    const debugger_ = context.debuggerContext;

    requireDebuggerEnabled(debugger_);

    let scripts = debugger_.getScripts();

    // Apply filter if provided
    if (request.params.filter) {
      scripts = debugger_.getScriptsByUrlPattern(request.params.filter);
    }

    const paginated = paginateOrThrow(scripts, {
      pageSize: request.params.pageSize,
      pageIdx: request.params.pageIdx,
    });
    const displayScripts = paginated.items;
    const pagination = paginated.meta;

    if (displayScripts.length === 0) {
      response.appendResponseLine('No scripts found.');
      response.setStructuredContent({scripts: [], pagination});
      return;
    }

    response.appendResponseLine(
      `Found ${scripts.length} script(s), showing ${paginated.startIndex + 1}-${paginated.endIndex}:\n`,
    );

    for (const script of displayScripts) {
      response.appendResponseLine(`- ID: ${script.scriptId}`);
      let displayUrl = script.url || '(inline/eval)';
      if (displayUrl.startsWith('data:') && displayUrl.length > 100) {
        displayUrl = displayUrl.substring(0, 100) + '... (truncated)';
      } else if (displayUrl.length > 200) {
        displayUrl = displayUrl.substring(0, 200) + '... (truncated)';
      }
      response.appendResponseLine(`  URL: ${displayUrl}`);
      if (script.sourceMapURL) {
        response.appendResponseLine(`  SourceMap: ${script.sourceMapURL}`);
      }
      response.appendResponseLine('');
    }
    if (pagination.hasNextPage) {
      response.appendResponseLine(
        `Next page: pageIdx=${pagination.pageIdx + 1}`,
      );
    }
    response.setStructuredContent({
      scripts: displayScripts.map(script => ({
        scriptId: script.scriptId,
        url: script.url || null,
        kind: script.url ? 'external' : 'inline_or_eval',
        sourceMapURL: script.sourceMapURL ?? null,
        hash: script.hash,
      })),
      pagination,
    });
  },
});

/**
 * Get the source code of a script.
 */
export const getScriptSource = defineTool({
  name: 'get_script_source',
  description:
    'Reads bounded source text for one loaded script by url OR scriptId (mutually exclusive) without executing or pausing the page. Inline line/full reads truncate above 4000 characters; offset/length reads an explicit character slice. WASM scripts return byte length metadata only.',
  annotations: {
    title: 'Get Script Source',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: true,
  },
  capabilities: ['debugger'],
  outputSchema: createToolOutputSchema({
    scriptId: zod.string(),
    sourceType: zod.enum(['javascript', 'wasm']),
    byteLength: zod.number().int().optional(),
    startOffset: zod.number().int().optional(),
    endOffset: zod.number().int().optional(),
    startLine: zod.number().int().optional(),
    endLine: zod.number().int().optional(),
    totalLines: zod.number().int().optional(),
    totalChars: zod.number().int().optional(),
    lineOffset: zod.number().int().optional(),
    source: zod.string().optional(),
    truncated: zod.boolean().optional(),
  }),
  schema: {
    url: zod
      .string()
      .optional()
      .describe(
        'Script URL (exact match tried before substring match). Mutually exclusive with scriptId.',
      ),
    scriptId: zod
      .string()
      .optional()
      .describe(
        'Context-scoped script ID (invalidated on navigation/target change). Mutually exclusive with url.',
      ),
    startLine: zod
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        'Inclusive 1-based start line. Mutually exclusive with offset/length.',
      ),
    endLine: zod
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        'Inclusive 1-based end line (>= startLine). Mutually exclusive with offset/length.',
      ),
    offset: zod
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'Zero-based character offset into the original source. Mutually exclusive with startLine/endLine.',
      ),
    length: zod
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        'Maximum characters to return from offset (default: 1000). Invalid unless offset is provided.',
      ),
  },
  handler: async (request, response, context) => {
    const debugger_ = context.debuggerContext;

    requireDebuggerEnabled(debugger_);

    const {url, startLine, endLine, offset, length} = request.params;
    let {scriptId} = request.params;

    if (!url && !scriptId) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'Either url or scriptId must be provided.',
      );
    }
    if (url && scriptId) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'Provide either url or scriptId, not both.',
      );
    }
    if (
      offset !== undefined &&
      (startLine !== undefined || endLine !== undefined)
    ) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'offset cannot be combined with startLine or endLine.',
      );
    }
    if (length !== undefined && offset === undefined) {
      throw new ToolError('INVALID_ARGUMENT', 'length requires offset.');
    }

    try {
      let source: string;
      let bytecode: string | undefined;
      let resolvedScriptId: string;
      if (url) {
        const result = await debugger_.getScriptSourceByUrl(url);
        source = result.source;
        bytecode = result.bytecode;
        resolvedScriptId = result.script.scriptId;
        response.appendResponseLine(
          `Resolved URL to script ${resolvedScriptId} (${result.script.url}).\n`,
        );
      } else {
        resolvedScriptId = scriptId!;
        const result = await debugger_.getScriptSource(resolvedScriptId);
        source = result.scriptSource;
        bytecode = result.bytecode;
      }
      scriptId = resolvedScriptId;

      if (!source && !bytecode) {
        throw new ToolError(
          'NOT_FOUND',
          `No source found for script ${scriptId}.`,
        );
      }

      if (bytecode) {
        const binaryData = Buffer.from(bytecode, 'base64');
        response.appendResponseLine(
          `Script ${scriptId} is a WebAssembly binary (${binaryData.length} bytes; text source unavailable inline).`,
        );
        response.setStructuredContent({
          scriptId,
          sourceType: 'wasm',
          byteLength: binaryData.length,
        });
        return;
      }

      // Character offset mode (for minified files)
      if (offset !== undefined) {
        if (offset > source.length) {
          throw new ToolError(
            'INVALID_ARGUMENT',
            `offset (${offset}) is out of range for script ${scriptId} (${source.length} chars; valid range: 0-${source.length}).`,
          );
        }
        const effectiveLength = length ?? DEFAULT_OFFSET_LENGTH;
        const start = Math.max(0, offset);
        const end = Math.min(source.length, start + effectiveLength);
        const extract = source.substring(start, end);

        const prefix = start > 0 ? '...' : '';
        const suffix = end < source.length ? '...' : '';

        response.appendResponseLine(
          `Source for script ${scriptId} (chars ${start}-${end} of ${source.length}):\n`,
        );
        response.appendResponseLine('```javascript');
        response.appendResponseLine(`${prefix}${extract}${suffix}`);
        response.appendResponseLine('```');
        response.setStructuredContent({
          scriptId,
          sourceType: 'javascript',
          startOffset: start,
          endOffset: end,
          totalChars: source.length,
          source: extract,
        });
        return;
      }

      // Line range mode (for normal files; 1-based document-global line numbers
      // matching search_in_sources, set_breakpoint, and get_paused_info).
      if (startLine !== undefined || endLine !== undefined) {
        if (
          startLine !== undefined &&
          endLine !== undefined &&
          endLine < startLine
        ) {
          throw new ToolError(
            'INVALID_ARGUMENT',
            `endLine (${endLine}) must be greater than or equal to startLine (${startLine}).`,
          );
        }
        const scriptOrigin =
          typeof debugger_.getScriptById === 'function'
            ? debugger_.getScriptById(scriptId)
            : undefined;
        const lineIndex = buildScriptLineIndex(source);
        const totalLines = lineIndex.lineStarts.length;
        const {startLine: originStartLine} =
          getEffectiveScriptOrigin(scriptOrigin);
        const firstDocLine = originStartLine + 1;
        const lastDocLine = firstDocLine + totalLines - 1;
        const requestedStart = startLine ?? firstDocLine;
        const requestedEnd = endLine ?? lastDocLine;
        const effectiveStart = Math.max(firstDocLine, requestedStart);
        const effectiveEnd = Math.min(lastDocLine, requestedEnd);
        if (effectiveStart > effectiveEnd) {
          let detail: string;
          if (startLine !== undefined && startLine > lastDocLine) {
            detail = `startLine (${startLine}) is out of range`;
          } else if (endLine !== undefined && endLine < firstDocLine) {
            detail = `endLine (${endLine}) is out of range`;
          } else {
            detail = `Requested line range ${requestedStart}-${requestedEnd} is out of range`;
          }
          throw new ToolError(
            'INVALID_ARGUMENT',
            `${detail} for script ${scriptId} (${totalLines} line(s); valid range: ${firstDocLine}-${lastDocLine}).`,
          );
        }
        const localStart = effectiveStart - firstDocLine;
        const localEndExclusive = effectiveEnd - firstDocLine + 1;
        const selectedLines: string[] = [];
        for (let i = localStart; i < localEndExclusive; i++) {
          selectedLines.push(getRawLineAt(lineIndex, i) ?? '');
        }
        const rawStart = lineIndex.lineStarts[localStart];
        const rawEnd =
          lineIndex.lineStarts[localEndExclusive - 1] +
          selectedLines[selectedLines.length - 1].length;
        const content = source.slice(rawStart, rawEnd);

        // If the selected range is too large, it's likely minified — truncate with offset metadata
        if (content.length > INLINE_SOURCE_LIMIT) {
          const lineOffset = rawStart;
          const preview = `${content.substring(0, INLINE_SOURCE_LIMIT)}...`;
          response.appendResponseLine(
            `Selected lines ${effectiveStart}-${effectiveEnd} of script ${scriptId} exceed the inline limit (${content.length} chars > ${INLINE_SOURCE_LIMIT}). Character offset for line ${effectiveStart}: ${lineOffset}.`,
          );
          response.appendResponseLine(
            `First ${INLINE_SOURCE_LIMIT} characters:\n`,
          );
          response.appendResponseLine('```javascript');
          response.appendResponseLine(preview);
          response.appendResponseLine('```');
          response.setStructuredContent({
            scriptId,
            sourceType: 'javascript',
            startLine: effectiveStart,
            endLine: effectiveEnd,
            totalLines,
            totalChars: content.length,
            lineOffset,
            source: preview,
            truncated: true,
          });
          return;
        }

        response.appendResponseLine(
          `Source for script ${scriptId} (lines ${effectiveStart}-${effectiveEnd}):\n`,
        );
        response.appendResponseLine('```javascript');
        for (let i = 0; i < selectedLines.length; i++) {
          response.appendResponseLine(
            `${effectiveStart + i}: ${selectedLines[i]}`,
          );
        }
        response.appendResponseLine('```');
        response.setStructuredContent({
          scriptId,
          sourceType: 'javascript',
          startLine: effectiveStart,
          endLine: effectiveEnd,
          totalLines,
          source: content,
        });
        return;
      }

      // Full source - bounded to INLINE_SOURCE_LIMIT
      if (source.length > INLINE_SOURCE_LIMIT) {
        response.appendResponseLine(
          `Script ${scriptId} exceeds inline limit (${source.length} chars > ${INLINE_SOURCE_LIMIT}).`,
        );
        response.appendResponseLine(
          `First ${INLINE_SOURCE_LIMIT} characters:\n`,
        );
        response.appendResponseLine('```javascript');
        response.appendResponseLine(
          source.substring(0, INLINE_SOURCE_LIMIT) + '...',
        );
        response.appendResponseLine('```');
      } else {
        response.appendResponseLine(`Source for script ${scriptId}:\n`);
        response.appendResponseLine('```javascript');
        response.appendResponseLine(source);
        response.appendResponseLine('```');
      }
      response.setStructuredContent({
        scriptId,
        sourceType: 'javascript',
        totalChars: source.length,
        source:
          source.length > INLINE_SOURCE_LIMIT
            ? `${source.substring(0, INLINE_SOURCE_LIMIT)}...`
            : source,
        truncated: source.length > INLINE_SOURCE_LIMIT,
      });
    } catch (error) {
      throwToolFailure('CDP_ERROR', 'Failed to get script source', error);
    }
  },
});

/**
 * Save full script source to a local file.
 */
export const saveScriptSource = defineTool({
  name: 'save_script_source',
  description:
    'Writes one complete JavaScript or WebAssembly script to a local file by url OR scriptId (mutually exclusive). Subject to --allowedRoots and requires confirmOverwrite=true for existing files. With format=true and a JS/TS file extension, Prettier reformats output (formatted line numbers will differ from live debugger locations).',
  annotations: {
    title: 'Save Script Source',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: false,
  },
  capabilities: ['debugger'],
  outputSchema: createToolOutputSchema({
    scriptId: zod.string().optional(),
    filename: zod.string(),
    sourceType: zod.enum(['javascript', 'wasm']).optional(),
    byteLength: zod.number().int().optional(),
    charLength: zod.number().int().optional(),
    formatted: zod.boolean().optional(),
  }),
  schema: {
    url: zod
      .string()
      .optional()
      .describe(
        'Script URL (exact match tried before substring match). Mutually exclusive with scriptId.',
      ),
    scriptId: zod
      .string()
      .optional()
      .describe(
        'Context-scoped script ID (invalidated on navigation/target change). Mutually exclusive with url.',
      ),
    filePath: zod
      .string()
      .describe(
        'Destination path (absolute or working-directory-relative; subject to --allowedRoots).',
      ),
    confirmOverwrite: zod
      .boolean()
      .default(false)
      .describe(
        'Must be true to overwrite an existing filePath. New files do not require confirmation.',
      ),
    format: zod
      .boolean()
      .optional()
      .default(true)
      .describe(
        'Format JS/TS extensions with Prettier (default: true). Formatted line numbers do not match live page locations.',
      ),
  },
  handler: async (request, response, context) => {
    const debugger_ = context.debuggerContext;

    requireDebuggerEnabled(debugger_);

    const {url, scriptId, filePath, format} = request.params;

    if (!url && !scriptId) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'Either url or scriptId must be provided.',
      );
    }
    if (url && scriptId) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'Provide either url or scriptId, not both.',
      );
    }

    try {
      let source: string;
      let bytecode: string | undefined;
      let resolvedId = scriptId;
      if (url) {
        const result = await debugger_.getScriptSourceByUrl(url);
        source = result.source;
        bytecode = result.bytecode;
        resolvedId = result.script.scriptId;
        response.appendResponseLine(
          `Resolved URL to script ${resolvedId} (${result.script.url}).`,
        );
      } else {
        const result = await debugger_.getScriptSource(scriptId!);
        source = result.scriptSource;
        bytecode = result.bytecode;
      }

      if (!source && !bytecode) {
        throw new ToolError(
          'NOT_FOUND',
          `No source found for script ${resolvedId}.`,
        );
      }

      if (bytecode) {
        const binaryData = Buffer.from(bytecode, 'base64');
        const result = await context.saveFile(binaryData, filePath, {
          confirmOverwrite: request.params.confirmOverwrite,
        });
        response.appendResponseLine(
          `Saved WASM script source to ${result.filename} (${binaryData.length} bytes).`,
        );
        response.setStructuredContent({
          scriptId: resolvedId,
          filename: result.filename,
          byteLength: binaryData.length,
          sourceType: 'wasm',
        });
      } else {
        let output = source;
        let formatNote = '';
        const ext = filePath.toLowerCase().match(/\.(m?[jt]sx?)$/)?.[1];
        if (format && ext) {
          const parser = ext.startsWith('t') ? 'typescript' : 'babel';
          try {
            output = await prettier.format(source, {
              parser,
              printWidth: 120,
            });
            formatNote = ' (formatted)';
          } catch (err) {
            formatNote = ` (format skipped: ${err instanceof Error ? err.message.split('\n')[0] : String(err)})`;
          }
        }
        const data = new TextEncoder().encode(output);
        const result = await context.saveFile(data, filePath, {
          confirmOverwrite: request.params.confirmOverwrite,
        });
        response.appendResponseLine(
          `Saved script source to ${result.filename} (${output.length} chars${formatNote}).`,
        );
        response.setStructuredContent({
          scriptId: resolvedId,
          filename: result.filename,
          sourceType: 'javascript',
          charLength: output.length,
          formatted: formatNote === ' (formatted)',
        });
      }
    } catch (error) {
      throwToolFailure('IO_ERROR', 'Failed to save script source', error);
    }
  },
});

/**
 * Search for a string in all loaded scripts.
 */
export const searchInSources = defineTool({
  name: 'search_in_sources',
  description:
    'Searches loaded external, inline, eval, and minified scripts in the selected debugger context for text or regex without executing or pausing the page. Read-only. Reports one entry per matching line with 1-based lineNumber, 0-based columnNumber and character offset of the first match on that line, centered previews, script search coverage, and context-scoped scriptIds.',
  annotations: {
    title: 'Search in Sources',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: true,
  },
  capabilities: ['debugger'],
  outputSchema: createToolOutputSchema({
    query: zod.string().optional(),
    totalMatches: zod.number().int().optional(),
    searchedScripts: zod.number().int().optional(),
    failedScripts: zod.number().int().optional(),
    skippedMinified: zod.number().int().optional(),
    matches: zod
      .array(
        zod.object({
          scriptId: zod.string(),
          url: zod.string().nullable(),
          kind: zod.enum(['external', 'inline_or_eval']),
          lineNumber: zod.number().int(),
          columnNumber: zod.number().int().optional(),
          offset: zod.number().int().optional(),
          lineContent: zod.string(),
        }),
      )
      .optional(),
  }),
  schema: {
    query: zod
      .string()
      .describe(
        'Literal text to match, or a regular-expression pattern when isRegex=true.',
      ),
    caseSensitive: zod
      .boolean()
      .optional()
      .default(false)
      .describe('Case-sensitive match when true (default: false).'),
    isRegex: zod
      .boolean()
      .optional()
      .default(false)
      .describe(
        'Treat query as a regular expression when true (default: false).',
      ),
    maxResults: zod
      .number()
      .int()
      .positive()
      .optional()
      .default(30)
      .describe('Maximum matches to return (default: 30).'),
    maxLineLength: zod
      .number()
      .int()
      .positive()
      .optional()
      .default(150)
      .describe(
        'Maximum characters in each matched-line preview (default: 150).',
      ),
    excludeMinified: zod
      .boolean()
      .optional()
      .default(false)
      .describe(
        'Skip lines longer than 10,000 characters when true (default: false).',
      ),
    urlFilter: zod
      .string()
      .optional()
      .describe(
        'Case-insensitive script-URL substring filter. Excludes unnamed inline/eval scripts.',
      ),
  },
  handler: async (request, response, context) => {
    const debugger_ = context.debuggerContext;

    requireDebuggerEnabled(debugger_);

    const {
      query,
      caseSensitive,
      isRegex,
      maxResults,
      maxLineLength,
      excludeMinified,
      urlFilter,
    } = request.params;

    let lineMatcher: RegExp;
    if (isRegex) {
      try {
        lineMatcher = new RegExp(query, caseSensitive ? '' : 'i');
      } catch (error) {
        throw new ToolError(
          'INVALID_ARGUMENT',
          `Invalid regular expression "${query}": ${error instanceof Error ? error.message : String(error)}`,
          {cause: error},
        );
      }
    } else {
      lineMatcher = new RegExp(escapeRegExp(query), caseSensitive ? '' : 'i');
    }

    try {
      const result = await debugger_.searchInScripts(query, {
        caseSensitive,
        isRegex,
        urlFilter,
      });
      const searchedScripts = result.searchedScripts ?? 0;
      const failedScripts = result.failedScripts ?? 0;

      assertSearchCoverage(searchedScripts, failedScripts);

      if (result.matches.length === 0) {
        response.appendResponseLine(
          `No matches found for "${query}" across ${searchedScripts} searched script(s).`,
        );
        if (failedScripts > 0) {
          response.appendResponseLine(
            `Coverage gap: ${failedScripts} script(s) could not be searched.`,
          );
        }
        response.setSummary?.(
          `0 matching lines for "${query}" (${searchedScripts} searched${failedScripts > 0 ? `, ${failedScripts} failed` : ''})`,
        );
        response.setStructuredContent({
          query,
          totalMatches: 0,
          searchedScripts,
          failedScripts,
          matches: [],
        });
        return;
      }

      // CDP splits search results only at LF. Count and filter individual
      // ECMAScript lines while keeping their offsets within the LF line.
      const displayMatches: Array<
        (typeof result.matches)[number] & {
          lineOffset: number;
          lineDelta: number;
          split: boolean;
        }
      > = [];
      const lowerFilter = urlFilter?.toLowerCase();
      let totalMatches = 0;
      let skippedMinified = 0;
      for (const match of result.matches) {
        if (lowerFilter && !match.url?.toLowerCase().includes(lowerFilter))
          continue;
        const index = /[\r\u2028\u2029]/.test(match.lineContent)
          ? buildScriptLineIndex(match.lineContent)
          : undefined;
        for (const [lineDelta, lineOffset] of (
          index?.lineStarts ?? [0]
        ).entries()) {
          const lineContent = index
            ? getRawLineAt(index, lineDelta)!
            : match.lineContent;
          if (index && !lineMatcher.test(lineContent)) continue;
          if (excludeMinified && lineContent.length > 10000) {
            skippedMinified++;
            continue;
          }
          totalMatches++;
          if (displayMatches.length < maxResults) {
            displayMatches.push({
              ...match,
              lineContent,
              lineOffset,
              lineDelta,
              split: Boolean(index),
            });
          }
        }
      }

      if (totalMatches === 0) {
        response.appendResponseLine(
          `No matches found for "${query}" across ${searchedScripts} searched script(s).`,
        );
        if (failedScripts > 0) {
          response.appendResponseLine(
            `Coverage gap: ${failedScripts} script(s) could not be searched.`,
          );
        }
        if (skippedMinified > 0) {
          response.appendResponseLine(
            `(${skippedMinified} matches in minified files were skipped. Set excludeMinified=false to include them.)`,
          );
        }
        response.setSummary?.(
          `0 matching lines for "${query}" (${searchedScripts} searched${failedScripts > 0 ? `, ${failedScripts} failed` : ''}${skippedMinified > 0 ? `, ${skippedMinified} minified skipped` : ''})`,
        );
        response.setStructuredContent({
          query,
          totalMatches: 0,
          searchedScripts,
          failedScripts,
          skippedMinified,
          matches: [],
        });
        return;
      }

      const sourceCache = new Map<
        string,
        {searchIndex: ScriptLineIndex; esIndex: ScriptLineIndex} | null
      >();
      const getSourceIndices = async (
        scriptId: string,
      ): Promise<{
        searchIndex: ScriptLineIndex;
        esIndex: ScriptLineIndex;
      } | null> => {
        if (sourceCache.has(scriptId)) {
          return sourceCache.get(scriptId) ?? null;
        }
        try {
          const fetched = await debugger_.getScriptSource(scriptId);
          const indices = fetched?.scriptSource
            ? {
                searchIndex: buildSearchLineIndex(fetched.scriptSource),
                esIndex: buildScriptLineIndex(fetched.scriptSource),
              }
            : null;
          sourceCache.set(scriptId, indices);
          return indices;
        } catch {
          sourceCache.set(scriptId, null);
          return null;
        }
      };

      const structuredMatches: Array<{
        scriptId: string;
        url: string | null;
        kind: 'external' | 'inline_or_eval';
        lineNumber: number;
        columnNumber?: number;
        offset?: number;
        lineContent: string;
      }> = [];

      response.appendResponseLine(
        `Found ${totalMatches} matching line(s) for "${query}" across ${searchedScripts} script(s)${totalMatches > maxResults ? ` (showing first ${maxResults})` : ''}:`,
      );
      if (failedScripts > 0) {
        response.appendResponseLine(
          `Coverage gap: ${failedScripts} script(s) could not be searched.`,
        );
      }
      if (skippedMinified > 0) {
        response.appendResponseLine(
          `(${skippedMinified} matches in minified files skipped)`,
        );
      }
      response.appendResponseLine('');

      for (const match of displayMatches) {
        const scriptId = match.scriptId;
        const url = match.url || '(inline)';

        // 1. Resolve the exact UTF-16 offset using V8's LF-based searchInContent
        //    line index so CR / U+2028 / U+2029 scripts never lose the match.
        // 2. Map that offset to ECMAScript (V8 Debugger) line/column, then
        //    apply effective script origin (respecting hasSourceURL=true).
        const indices = await getSourceIndices(scriptId);
        const searchLine =
          indices !== null
            ? getRawLineAt(indices.searchIndex, match.lineNumber)
            : undefined;
        let resolvedLine = match.split
          ? (searchLine?.slice(
              match.lineOffset,
              match.lineOffset + match.lineContent.length,
            ) ?? match.lineContent)
          : (searchLine ?? match.lineContent);
        let searchHit = findFirstMatchInLine(resolvedLine, lineMatcher);
        let usedSourceLine = searchLine !== undefined;
        if (usedSourceLine && searchHit === undefined) {
          const fallbackHit = findFirstMatchInLine(
            match.lineContent,
            lineMatcher,
          );
          if (fallbackHit !== undefined) {
            resolvedLine = match.lineContent;
            searchHit = fallbackHit;
            usedSourceLine = false;
          }
        }
        const offset =
          usedSourceLine && searchHit !== undefined
            ? indices!.searchIndex.lineStarts[match.lineNumber] +
              match.lineOffset +
              searchHit.index
            : undefined;

        let esLine = match.lineNumber + match.lineDelta;
        let esColumn = searchHit?.index;
        let previewLine = resolvedLine;
        if (indices !== null && offset !== undefined) {
          const esLoc = offsetToScriptLocation(indices.esIndex, offset);
          esLine = esLoc.lineNumber;
          esColumn = esLoc.columnNumber;
          previewLine = getRawLineAt(indices.esIndex, esLine) ?? resolvedLine;
        }

        const scriptOrigin =
          typeof debugger_.getScriptById === 'function'
            ? debugger_.getScriptById(scriptId)
            : undefined;
        const docLocation = scriptToDocumentLocation(scriptOrigin, {
          lineNumber: esLine,
          columnNumber: esColumn ?? 0,
        });
        const lineNum = docLocation.lineNumber + 1;
        const columnNumber =
          esColumn !== undefined ? docLocation.columnNumber : undefined;

        // Build bounded preview from the clean ECMAScript line, centered on esColumn.
        const effectiveMaxLen = maxLineLength;
        let preview: string;
        if (previewLine.length <= effectiveMaxLen) {
          preview = previewLine.trim();
        } else if (esColumn !== undefined) {
          const halfLen = Math.floor(effectiveMaxLen / 2);
          let start = Math.max(0, esColumn - halfLen);
          let end = start + effectiveMaxLen;
          if (end > previewLine.length) {
            end = previewLine.length;
            start = Math.max(0, end - effectiveMaxLen);
          }
          const prefix = start > 0 ? '...' : '';
          const suffix = end < previewLine.length ? '...' : '';
          preview = prefix + previewLine.substring(start, end) + suffix;
        } else {
          const trimmed = previewLine.trim();
          preview =
            trimmed.length > effectiveMaxLen
              ? trimmed.substring(0, effectiveMaxLen) + '...'
              : trimmed;
        }

        const coordSuffix =
          columnNumber !== undefined
            ? `:${columnNumber}${offset !== undefined ? ` (offset ${offset})` : ''}`
            : '';
        response.appendResponseLine(
          `[${scriptId}] ${url}:${lineNum}${coordSuffix}`,
        );
        response.appendResponseLine(`  ${preview}`);
        response.appendResponseLine('');
        structuredMatches.push({
          scriptId,
          url: match.url || null,
          kind: match.url ? 'external' : 'inline_or_eval',
          lineNumber: lineNum,
          ...(columnNumber !== undefined ? {columnNumber} : {}),
          ...(offset !== undefined ? {offset} : {}),
          lineContent: preview,
        });
      }

      response.setSummary?.(
        `${totalMatches} matching line(s) for "${query}" (${searchedScripts} searched${failedScripts > 0 ? `, ${failedScripts} failed` : ''})`,
      );
      response.setStructuredContent({
        query,
        totalMatches,
        searchedScripts,
        failedScripts,
        skippedMinified,
        matches: structuredMatches,
      });
    } catch (error) {
      throwToolFailure('CDP_ERROR', 'Source search failed', error);
    }
  },
});
