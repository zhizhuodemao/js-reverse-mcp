/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import {zod} from '../third_party/index.js';
import {ToolError} from '../ToolError.js';
import {paginateOrThrow} from '../utils/pagination.js';

import {ToolCategory} from './categories.js';
import {
  createToolOutputSchema,
  defineTool,
  PAGINATION_OUTPUT_SCHEMA,
  paginationSchema,
} from './ToolDefinition.js';

const PREVIEW_CHAR_LIMIT = 160;

export const addInitScript = defineTool({
  name: 'add_init_script',
  description:
    'Registers a JavaScript snippet via CDP Page.addScriptToEvaluateOnNewDocument to run in the main world before any document scripts on future navigations or reloads of the selected page. Defaults to allFrames=false (main page session only, avoiding cross-origin iframe pollution); set allFrames=true to also inject at document_start into all current and future cross-origin OOPIFs without Fetch/HTML route rewriting. Not retroactive to the currently loaded document.',
  annotations: {
    title: 'Add Init Script',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: true,
  },
  outputSchema: createToolOutputSchema({
    id: zod.string(),
    name: zod.string().nullable(),
    allFrames: zod.boolean(),
    charLength: zod.number().int(),
    activeCount: zod.number().int(),
  }),
  schema: {
    source: zod
      .string()
      .min(1)
      .describe(
        'JavaScript source executed before document scripts on future navigations/reloads of the selected page.',
      ),
    name: zod
      .string()
      .trim()
      .min(1)
      .optional()
      .describe('Optional label shown in list_init_scripts.'),
    allFrames: zod
      .boolean()
      .optional()
      .describe(
        'Set true to also inject at document_start into all current and future cross-origin OOPIFs via pure CDP (no HTML/CSP rewriting). Defaults to false (main page session only).',
      ),
  },
  handler: async (request, response, context) => {
    const entry = await context.addInitScript(
      request.params.source,
      request.params.name,
      request.params.allFrames ?? false,
    );
    const activeCount = context.listInitScripts().length;
    const label = entry.name ? ` (${entry.name})` : '';
    const scope = entry.allFrames
      ? 'all frames including cross-origin OOPIFs'
      : 'selected page session';
    response.appendResponseLine(
      `Registered init script ${entry.id}${label} (${entry.source.length} chars; scope: ${scope}; ${activeCount} active on selected page).`,
    );
    response.appendResponseLine(
      'Takes effect on future navigations or reloads of the selected page.',
    );
    response.setStructuredContent({
      id: entry.id,
      name: entry.name ?? null,
      allFrames: entry.allFrames,
      charLength: entry.source.length,
      activeCount,
    });
  },
});

export const listInitScripts = defineTool({
  name: 'list_init_scripts',
  description:
    'Lists MCP-registered pre-load init scripts currently active on the selected page. Read-only.',
  annotations: {
    title: 'List Init Scripts',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: true,
  },
  outputSchema: createToolOutputSchema({
    scripts: zod.array(
      zod.object({
        id: zod.string(),
        name: zod.string().nullable(),
        allFrames: zod.boolean(),
        charLength: zod.number().int(),
        preview: zod.string(),
      }),
    ),
    pagination: PAGINATION_OUTPUT_SCHEMA,
  }),
  schema: paginationSchema,
  handler: async (request, response, context) => {
    const scripts = context.listInitScripts();
    const paginated = paginateOrThrow(scripts, {
      pageSize: request.params.pageSize,
      pageIdx: request.params.pageIdx,
    });

    if (scripts.length === 0) {
      response.appendResponseLine('No active init scripts on selected page.');
      response.setStructuredContent({scripts: [], pagination: paginated.meta});
      return;
    }

    response.appendResponseLine(
      `Active init scripts (${scripts.length} total), showing ${paginated.startIndex + 1}-${paginated.endIndex}:`,
    );
    const structuredScripts = paginated.items.map(entry => {
      const normalized = entry.source.replace(/\s+/g, ' ').trim();
      const preview =
        normalized.length > PREVIEW_CHAR_LIMIT
          ? `${normalized.slice(0, PREVIEW_CHAR_LIMIT)}...`
          : normalized;
      const label = entry.name ? ` (${entry.name})` : '';
      const scopeTag = entry.allFrames ? ' [allFrames]' : '';
      response.appendResponseLine(
        `- ID: ${entry.id}${label}${scopeTag} (${entry.source.length} chars) — ${preview}`,
      );
      return {
        id: entry.id,
        name: entry.name ?? null,
        allFrames: entry.allFrames,
        charLength: entry.source.length,
        preview,
      };
    });

    response.setStructuredContent({
      scripts: structuredScripts,
      pagination: paginated.meta,
    });
  },
});

export const removeInitScript = defineTool({
  name: 'remove_init_script',
  description:
    'Removes one MCP-registered init script by id or all init scripts on the selected page. Does not undo effects already executed in the current document.',
  annotations: {
    title: 'Remove Init Script',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
  },
  outputSchema: createToolOutputSchema({
    removedIds: zod.array(zod.string()),
    remainingCount: zod.number().int(),
  }),
  schema: {
    id: zod
      .string()
      .min(1)
      .optional()
      .describe(
        'Identifier returned by add_init_script or list_init_scripts. Mutually exclusive with all=true.',
      ),
    all: zod
      .boolean()
      .optional()
      .describe(
        'Set true to remove all init scripts registered on the selected page. Mutually exclusive with id.',
      ),
  },
  handler: async (request, response, context) => {
    const {id, all} = request.params;
    const hasId = id !== undefined;
    const removeAll = all === true;

    if ((hasId && removeAll) || (!hasId && !removeAll)) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'Provide either id or all=true, not both and not neither.',
      );
    }

    if (hasId) {
      await context.removeInitScript(id);
      const remainingCount = context.listInitScripts().length;
      response.appendResponseLine(`Removed init script ${id}.`);
      response.setStructuredContent({
        removedIds: [id],
        remainingCount,
      });
      return;
    }

    const result = await context.clearInitScripts();
    if (result.failedIds.length > 0) {
      throw new ToolError(
        'CDP_ERROR',
        `Init script removal was partial: removed ${result.removedIds.length}, failed ${result.failedIds.length} (${result.failedIds.join(', ')}).`,
        {retryable: true},
      );
    }
    const remainingCount = context.listInitScripts().length;
    response.appendResponseLine(
      `Removed ${result.removedIds.length} init script(s).`,
    );
    response.setStructuredContent({
      removedIds: result.removedIds,
      remainingCount,
    });
  },
});
