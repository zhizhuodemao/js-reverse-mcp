/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as prettier from 'prettier';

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
        if (offset >= source.length && source.length > 0) {
          throw new ToolError(
            'INVALID_ARGUMENT',
            `offset (${offset}) is out of range for script ${scriptId} (${source.length} chars; valid range: 0-${source.length - 1}).`,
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

      // Line range mode (for normal files)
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
        const lines = source.split('\n');
        const requestedStart = startLine ?? 1;
        if (requestedStart > lines.length) {
          throw new ToolError(
            'INVALID_ARGUMENT',
            `startLine (${requestedStart}) is out of range for script ${scriptId} (${lines.length} line(s); valid range: 1-${lines.length}).`,
          );
        }
        const start = requestedStart - 1; // Convert to 0-based
        const end = endLine ?? lines.length;
        const selectedLines = lines.slice(start, end);
        const content = selectedLines.join('\n');

        // If the selected range is too large, it's likely minified — truncate with offset metadata
        if (content.length > INLINE_SOURCE_LIMIT) {
          const lineOffset = lines
            .slice(0, start)
            .reduce((sum, l) => sum + l.length + 1, 0);
          const preview = `${content.substring(0, INLINE_SOURCE_LIMIT)}...`;
          response.appendResponseLine(
            `Selected lines ${start + 1}-${Math.min(end, lines.length)} of script ${scriptId} exceed the inline limit (${content.length} chars > ${INLINE_SOURCE_LIMIT}). Character offset for line ${start + 1}: ${lineOffset}.`,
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
            startLine: start + 1,
            endLine: Math.min(end, lines.length),
            totalLines: lines.length,
            totalChars: content.length,
            lineOffset,
            source: preview,
            truncated: true,
          });
          return;
        }

        response.appendResponseLine(
          `Source for script ${scriptId} (lines ${start + 1}-${Math.min(end, lines.length)}):\n`,
        );
        response.appendResponseLine('```javascript');
        for (let i = 0; i < selectedLines.length; i++) {
          response.appendResponseLine(`${start + i + 1}: ${selectedLines[i]}`);
        }
        response.appendResponseLine('```');
        response.setStructuredContent({
          scriptId,
          sourceType: 'javascript',
          startLine: start + 1,
          endLine: Math.min(end, lines.length),
          totalLines: lines.length,
          source: selectedLines.join('\n'),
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
    'Searches loaded external, inline, eval, and minified scripts in the selected debugger context for text or regex without executing or pausing the page. Read-only. Returns 1-based line numbers, centered line previews, and context-scoped scriptIds.',
  annotations: {
    title: 'Search in Sources',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: true,
  },
  capabilities: ['debugger'],
  outputSchema: createToolOutputSchema({
    query: zod.string().optional(),
    totalMatches: zod.number().int().optional(),
    skippedMinified: zod.number().int().optional(),
    matches: zod
      .array(
        zod.object({
          scriptId: zod.string(),
          url: zod.string().nullable(),
          kind: zod.enum(['external', 'inline_or_eval']),
          lineNumber: zod.number().int(),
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

    let compiledRegex: RegExp | undefined;
    if (isRegex) {
      try {
        compiledRegex = new RegExp(query, caseSensitive ? '' : 'i');
      } catch (error) {
        throw new ToolError(
          'INVALID_ARGUMENT',
          `Invalid regular expression "${query}": ${error instanceof Error ? error.message : String(error)}`,
          {cause: error},
        );
      }
    }

    try {
      const result = await debugger_.searchInScripts(query, {
        caseSensitive,
        isRegex,
        urlFilter,
      });

      if (result.matches.length === 0) {
        response.appendResponseLine(`No matches found for "${query}".`);
        response.setStructuredContent({query, totalMatches: 0, matches: []});
        return;
      }

      // Filter matches
      let filteredMatches = result.matches;

      // Apply URL filter
      if (urlFilter) {
        const lowerFilter = urlFilter.toLowerCase();
        filteredMatches = filteredMatches.filter(
          m => m.url && m.url.toLowerCase().includes(lowerFilter),
        );
      }

      // Filter out minified files (lines > 10000 chars)
      const minifiedThreshold = 10000;
      let skippedMinified = 0;
      if (excludeMinified) {
        const beforeCount = filteredMatches.length;
        filteredMatches = filteredMatches.filter(m => {
          if (m.lineContent.length > minifiedThreshold) {
            return false;
          }
          return true;
        });
        skippedMinified = beforeCount - filteredMatches.length;
      }

      if (filteredMatches.length === 0) {
        response.appendResponseLine(`No matches found for "${query}".`);
        if (skippedMinified > 0) {
          response.appendResponseLine(
            `(${skippedMinified} matches in minified files were skipped. Set excludeMinified=false to include them.)`,
          );
        }
        response.setStructuredContent({
          query,
          totalMatches: 0,
          skippedMinified,
          matches: [],
        });
        return;
      }

      const displayMatches = filteredMatches.slice(0, maxResults);
      const totalMatches = filteredMatches.length;
      const structuredMatches: Array<{
        scriptId: string;
        url: string | null;
        kind: 'external' | 'inline_or_eval';
        lineNumber: number;
        lineContent: string;
      }> = [];

      response.appendResponseLine(
        `Found ${totalMatches} match(es) for "${query}"${totalMatches > maxResults ? ` (showing first ${maxResults})` : ''}:`,
      );
      if (skippedMinified > 0) {
        response.appendResponseLine(
          `(${skippedMinified} matches in minified files skipped)`,
        );
      }
      response.appendResponseLine('');

      for (const match of displayMatches) {
        const lineNum = match.lineNumber + 1;
        const scriptId = match.scriptId;
        const url = match.url || '(inline)';

        // Truncate line content, centering around the match if possible
        let preview = match.lineContent.trim();
        const effectiveMaxLen = maxLineLength;
        if (preview.length > effectiveMaxLen) {
          // Try to find the query position to center the preview
          let matchPos = -1;
          if (compiledRegex) {
            const regexMatch = compiledRegex.exec(preview);
            matchPos = regexMatch ? regexMatch.index : -1;
          } else {
            const lowerContent = caseSensitive
              ? preview
              : preview.toLowerCase();
            const lowerQuery = caseSensitive ? query : query.toLowerCase();
            matchPos = lowerContent.indexOf(lowerQuery);
          }

          if (matchPos >= 0) {
            // Center around match position
            const halfLen = Math.floor(effectiveMaxLen / 2);
            let start = Math.max(0, matchPos - halfLen);
            let end = start + effectiveMaxLen;

            if (end > preview.length) {
              end = preview.length;
              start = Math.max(0, end - effectiveMaxLen);
            }

            const prefix = start > 0 ? '...' : '';
            const suffix = end < preview.length ? '...' : '';
            preview = prefix + preview.substring(start, end) + suffix;
          } else {
            // Fallback: truncate from start
            preview = preview.substring(0, effectiveMaxLen) + '...';
          }
        }

        response.appendResponseLine(`[${scriptId}] ${url}:${lineNum}`);
        response.appendResponseLine(`  ${preview}`);
        response.appendResponseLine('');
        structuredMatches.push({
          scriptId,
          url: match.url || null,
          kind: match.url ? 'external' : 'inline_or_eval',
          lineNumber: lineNum,
          lineContent: preview,
        });
      }

      response.setStructuredContent({
        query,
        totalMatches,
        skippedMinified,
        matches: structuredMatches,
      });
    } catch (error) {
      throwToolFailure('CDP_ERROR', 'Source search failed', error);
    }
  },
});
