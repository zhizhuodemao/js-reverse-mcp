/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {Frame} from '../third_party/index.js';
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

function getFrameDepth(frame: Frame): number {
  let depth = 0;
  let parent = frame.parentFrame();
  while (parent) {
    depth++;
    parent = parent.parentFrame();
  }
  return depth;
}

/**
 * List frames (including iframes) in the currently selected page.
 */
export const listFrames = defineTool({
  name: 'list_frames',
  description:
    'Lists frames (main frame and iframes) in the currently selected page with snapshot indices, URLs, names, nesting depth, and selection state. Read-only; indices may shift on navigation or frame attachment/detachment.',
  annotations: {
    title: 'List Frames',
    category: ToolCategory.DEBUGGING,
    readOnlyHint: true,
  },
  outputSchema: createToolOutputSchema({
    frames: zod.array(
      zod.object({
        frameIdx: zod.number().int(),
        url: zod.string(),
        name: zod.string(),
        selected: zod.boolean(),
        depth: zod.number().int(),
      }),
    ),
    pagination: PAGINATION_OUTPUT_SCHEMA,
    frameSelectionInvalidated: zod.literal(true).optional(),
  }),
  schema: paginationSchema,
  handler: async (request, response, context) => {
    const page = context.getSelectedPage();
    const frames = page.frames();
    const currentFrame = context.getSelectedFrameIfLive
      ? context.getSelectedFrameIfLive()
      : context.getSelectedFrame();
    const frameSelectionInvalidated = Boolean(
      context.isFrameSelectionInvalidated?.() ||
        (context.getSelectedFrameIfLive && currentFrame === undefined),
    );

    const paginated = paginateOrThrow(frames, {
      pageSize: request.params.pageSize,
      pageIdx: request.params.pageIdx,
    });

    if (frames.length === 0) {
      response.appendResponseLine('No frames found.');
      response.setStructuredContent({
        frames: [],
        pagination: paginated.meta,
      });
      return;
    }

    response.appendResponseLine(
      `Frames (${frames.length} total), showing ${paginated.startIndex + 1}-${paginated.endIndex}:\n`,
    );

    for (let offset = 0; offset < paginated.items.length; offset++) {
      const frame = paginated.items[offset];
      const i = paginated.startIndex + offset;
      const isSelected = frame === currentFrame;
      const indent = getFrameDepth(frame);
      const prefix = '  '.repeat(indent);
      const marker = isSelected ? ' [selected]' : '';
      const name = frame.name() ? ` name="${frame.name()}"` : '';
      response.appendResponseLine(
        `${prefix}${i}: ${frame.url() || '(empty)'}${name}${marker}`,
      );
    }
    if (frameSelectionInvalidated) {
      response.appendResponseLine(
        'Selected frame invalidated (previously selected iframe was detached).',
      );
    }
    if (paginated.meta.hasNextPage) {
      response.appendResponseLine(
        `Next page: pageIdx=${paginated.meta.pageIdx + 1}`,
      );
    }
    const selectedFrameIdx = currentFrame ? frames.indexOf(currentFrame) : -1;
    response.setSummary?.(
      frameSelectionInvalidated
        ? `${frames.length} frame${frames.length === 1 ? '' : 's'}, frame selection invalidated`
        : `${frames.length} frame${frames.length === 1 ? '' : 's'}${selectedFrameIdx >= 0 ? `, selected frame ${selectedFrameIdx}` : ''}`,
    );
    response.setStructuredContent({
      frames: paginated.items.map((frame, offset) => ({
        frameIdx: paginated.startIndex + offset,
        url: frame.url(),
        name: frame.name(),
        selected: frame === currentFrame,
        depth: getFrameDepth(frame),
      })),
      pagination: paginated.meta,
      ...(frameSelectionInvalidated ? {frameSelectionInvalidated: true} : {}),
    });
  },
});

/**
 * Select a frame in the currently selected page.
 */
export const selectFrame = defineTool({
  name: 'select_frame',
  description:
    'Selects a frame within the currently selected page by snapshot index from list_frames as the target for subsequent frame-aware tools; index 0 restores the main frame. Does not switch browser pages or force Debugger activation.',
  annotations: {
    title: 'Select Frame',
    category: ToolCategory.DEBUGGING,
    readOnlyHint: false,
  },
  outputSchema: createToolOutputSchema({
    selectedFrame: zod.object({
      frameIdx: zod.number().int(),
      url: zod.string(),
      name: zod.string(),
      isMainFrame: zod.boolean(),
    }),
  }),
  schema: {
    frameIdx: zod
      .number()
      .int()
      .min(0)
      .describe(
        'Zero-based frame index from list_frames; 0 selects the main frame.',
      ),
  },
  handler: async (request, response, context) => {
    const page = context.getSelectedPage();
    const frames = page.frames();
    const {frameIdx} = request.params;

    if (frameIdx >= frames.length) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        `Invalid frame index ${frameIdx}. Available: 0-${frames.length - 1}.`,
      );
    }

    const frame = frames[frameIdx];

    if (frameIdx === 0) {
      await context.resetSelectedFrame();
      response.appendResponseLine('Switched to main frame.');
    } else {
      await context.selectFrame(frame);
      const name = frame.name() ? ` (name: "${frame.name()}")` : '';
      response.appendResponseLine(
        `Switched to frame ${frameIdx}: ${frame.url()}${name}`,
      );
    }
    response.setStructuredContent({
      selectedFrame: {
        frameIdx,
        url: frame.url(),
        name: frame.name(),
        isMainFrame: frameIdx === 0,
      },
    });
  },
});
