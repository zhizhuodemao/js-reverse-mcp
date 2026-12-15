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
    'Discovers JavaScript currently loaded in the selected debugger context—the main frame by default, or the frame chosen with select_frame. Use select_frame first for iframe-specific source/debugger work. Includes external, inline, and eval scripts in that context; if you already know a function name, endpoint, or code literal, use search_in_sources instead. Each result includes a context-scoped scriptId that expires on reload, navigation, or debugger target change and, for external scripts, a URL that is the preferred selector for get_script_source or save_script_source.',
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
        'Case-insensitive URL substring used to narrow external scripts. It does not search source text or match unnamed inline/eval scripts; use search_in_sources for code-content queries.',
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
    'Reads a small source region around a search match, paused location, or known statement without executing or pausing the page. Select by URL when available because URL-backed scripts can be resolved again after navigation; use the debugger-context-scoped scriptId only for current inline/eval scripts. Use line ranges for normal source and offset/length for minified single-line bundles. For a whole, minified, or WASM source, use save_script_source; to observe runtime values next, call set_breakpoint_on_text against the original loaded source.',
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
        'URL from list_scripts, search_in_sources, or a call stack. Preferred stable selector for URL-backed scripts; resolution tries an exact match before a substring match, so provide enough of the URL to avoid ambiguity.',
      ),
    scriptId: zod
      .string()
      .optional()
      .describe(
        'Debugger-context-scoped script ID from list_scripts, search_in_sources, or paused information. Required for unnamed inline/eval scripts, but invalid after reload, navigation, or debugger target/frame change; prefer url for external scripts.',
      ),
    startLine: zod
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        'Inclusive 1-based start line, typically copied from search_in_sources or paused information. Use with endLine for normal multi-line source.',
      ),
    endLine: zod
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        'Inclusive 1-based end line for a bounded multi-line snippet. Omit both line bounds and use offset/length for a minified single-line bundle.',
      ),
    offset: zod
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'Zero-based character offset into the original source. Use for a bounded read of minified single-line code when line ranges would be too large.',
      ),
    length: zod
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        'Maximum characters to return from offset (default: 1000 when offset is provided). Invalid unless offset is provided.',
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
      if (url) {
        const result = await debugger_.getScriptSourceByUrl(url);
        source = result.source;
        bytecode = result.bytecode;
        scriptId = result.script.scriptId;
        response.appendResponseLine(
          `Resolved URL to script ${scriptId} (${result.script.url}).\n`,
        );
      } else {
        const result = await debugger_.getScriptSource(scriptId!);
        source = result.scriptSource;
        bytecode = result.bytecode;
      }

      if (!source && !bytecode) {
        throw new ToolError(
          'NOT_FOUND',
          `No source found for script ${scriptId}.`,
        );
      }

      if (bytecode) {
        const binaryData = Buffer.from(bytecode, 'base64');
        response.appendResponseLine(
          `Script ${scriptId} is a WebAssembly binary file (${binaryData.length} bytes). Please use save_script_source to download it as a .wasm file.`,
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
        const start = (startLine ?? 1) - 1; // Convert to 0-based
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
    'Saves one complete JavaScript or WASM source for local inspection when an inline snippet is insufficient, especially for large or minified bundles. Prefer get_script_source for a small known region and search_in_sources to locate text across loaded scripts first. With format=true, destinations using a supported JavaScript/TypeScript extension are formatted by default; other extensions preserve raw source, and formatted line numbers may differ from the live page. Use distinctive text plus the original URL with set_breakpoint_on_text for runtime debugging. The returned filename is the resolved local path, while scriptId remains scoped to the current debugger context.',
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
        'URL from list_scripts, search_in_sources, or a call stack. Preferred over scriptId because it can be resolved again after navigation; exact match is tried before substring match.',
      ),
    scriptId: zod
      .string()
      .optional()
      .describe(
        'Debugger-context-scoped script ID from list_scripts or search_in_sources. Use for unnamed inline/eval scripts; it becomes invalid after reload, navigation, or debugger target/frame change.',
      ),
    filePath: zod
      .string()
      .describe(
        'Destination path for the complete source, absolute or relative to the server working directory and subject to --allowedRoots. A JavaScript/TypeScript extension enables formatting; use .wasm for bytecode or another extension to preserve raw text.',
      ),
    confirmOverwrite: zod
      .boolean()
      .default(false)
      .describe(
        'Set true only to authorize replacing an existing filePath. A new file does not require overwrite confirmation.',
      ),
    format: zod
      .boolean()
      .optional()
      .default(true)
      .describe(
        'Format supported JavaScript/TypeScript extensions for readability (default: true). Set false when exact source bytes or original line layout matter; formatted line numbers cannot be used as live breakpoint locations.',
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
    'Finds a known function name, endpoint, string literal, token, or code pattern in JavaScript loaded by the selected debugger context—the main frame by default, or the frame chosen with select_frame. It searches external, inline/eval, and minified sources in that context without executing or pausing the page, returning 1-based lines plus context-scoped scriptIds; URLs are the preferred selectors for URL-backed matches. Use select_frame first for iframe-specific source work, get_script_source for nearby context, save_script_source for a whole bundle, or set_breakpoint_on_text when runtime values are needed. For a known captured request, prefer get_request_initiator before a broad source search.',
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
        'Source text to locate, or a regular-expression pattern when isRegex=true. Prefer a distinctive function name, endpoint, property, or literal that can also anchor set_breakpoint_on_text.',
      ),
    caseSensitive: zod
      .boolean()
      .optional()
      .default(false)
      .describe(
        'Match case exactly when true. Leave false for discovery; set true when choosing exact code text for a breakpoint.',
      ),
    isRegex: zod
      .boolean()
      .optional()
      .default(false)
      .describe(
        'Interpret query as a regular expression when true. Leave false for literal endpoint, token, and code-text searches.',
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
        'Skip sources with very long lines when true. Keep the default false for reverse engineering because relevant code often exists only in compressed bundles.',
      ),
    urlFilter: zod
      .string()
      .optional()
      .describe(
        'Case-insensitive script-URL substring used to narrow matches to a known bundle or domain. It excludes unnamed inline/eval scripts.',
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
          const lowerContent = caseSensitive ? preview : preview.toLowerCase();
          const lowerQuery = caseSensitive ? query : query.toLowerCase();
          const matchPos = isRegex ? 0 : lowerContent.indexOf(lowerQuery);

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

      response.appendResponseLine('---');
      response.appendResponseLine(
        'Tip: Use get_script_source(url=..., startLine, endLine) to view full context around a match. Using url is preferred over scriptId as it stays valid across page navigations.',
      );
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
