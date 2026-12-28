/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {zod} from '../third_party/index.js';
import {ToolError} from '../ToolError.js';

import {ToolCategory} from './categories.js';
import {createToolOutputSchema, defineTool} from './ToolDefinition.js';

export const screenshot = defineTool({
  name: 'take_screenshot',
  description:
    'Captures a PNG or JPEG screenshot of the selected page viewport (or full scrollable document with fullPage=true) and reports CSS viewport dimensions with devicePixelRatio so physical screenshot pixels can be converted to 1x CSS coordinates for click_element(x, y). Attaches images under 2 MB inline; larger captures without filePath are written to a temporary file. Writing to filePath enforces --allowedRoots and requires confirmOverwrite=true for existing files.',
  annotations: {
    title: 'Take Screenshot',
    category: ToolCategory.DEBUGGING,
    // Not read-only due to filePath param.
    readOnlyHint: false,
  },
  outputSchema: createToolOutputSchema({
    format: zod.enum(['png', 'jpeg']),
    fullPage: zod.boolean(),
    byteLength: zod.number().int(),
    viewport: zod
      .object({
        width: zod.number().int(),
        height: zod.number().int(),
        devicePixelRatio: zod.number(),
      })
      .optional(),
    filename: zod.string().optional(),
    attached: zod.boolean().optional(),
  }),
  schema: {
    format: zod
      .enum(['png', 'jpeg'])
      .default('png')
      .describe('Image format (default: "png").'),
    quality: zod
      .number()
      .min(0)
      .max(100)
      .optional()
      .describe(
        'JPEG compression quality (0-100). Only valid when format="jpeg".',
      ),
    fullPage: zod
      .boolean()
      .optional()
      .describe(
        'Capture the entire scrollable document when true; defaults to visible viewport.',
      ),
    filePath: zod
      .string()
      .optional()
      .describe(
        'Destination path (absolute or working-directory-relative; subject to --allowedRoots). Omit to attach inline.',
      ),
    confirmOverwrite: zod
      .boolean()
      .default(false)
      .describe(
        'Must be true to overwrite an existing filePath. Invalid unless filePath is provided.',
      ),
  },
  handler: async (request, response, context) => {
    if (
      request.params.format === 'png' &&
      request.params.quality !== undefined
    ) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'quality is only supported when format="jpeg".',
      );
    }
    if (request.params.confirmOverwrite && !request.params.filePath) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'confirmOverwrite requires filePath.',
      );
    }

    const page = context.getSelectedPage();

    const format = request.params.format;
    const quality = format === 'png' ? undefined : request.params.quality;

    const screenshot = await page.screenshot({
      type: format,
      fullPage: request.params.fullPage,
      quality,
    });

    let viewport:
      | {width: number; height: number; devicePixelRatio: number}
      | undefined;
    if (typeof page.evaluate === 'function') {
      const measured = await page
        .evaluate(() => ({
          width: Math.round(window.innerWidth),
          height: Math.round(window.innerHeight),
          devicePixelRatio: window.devicePixelRatio,
        }))
        .catch(() => undefined);
      if (
        measured &&
        Number.isFinite(measured.width) &&
        Number.isFinite(measured.height) &&
        Number.isFinite(measured.devicePixelRatio)
      ) {
        viewport = measured;
      }
    }

    if (request.params.fullPage) {
      response.appendResponseLine(
        'Took a screenshot of the full current page.',
      );
    } else {
      response.appendResponseLine(
        "Took a screenshot of the current page's viewport.",
      );
    }
    if (viewport) {
      response.appendResponseLine(
        `CSS viewport: ${viewport.width}x${viewport.height} (devicePixelRatio=${viewport.devicePixelRatio}).`,
      );
    }

    if (request.params.filePath) {
      const file = await context.saveFile(screenshot, request.params.filePath, {
        confirmOverwrite: request.params.confirmOverwrite,
      });
      response.appendResponseLine(`Saved screenshot to ${file.filename}.`);
      response.setStructuredContent({
        format,
        fullPage: request.params.fullPage ?? false,
        byteLength: screenshot.length,
        ...(viewport ? {viewport} : {}),
        filename: file.filename,
      });
    } else if (screenshot.length >= 2_000_000) {
      const {filename} = await context.saveTemporaryFile(
        screenshot,
        `image/${request.params.format}`,
      );
      response.appendResponseLine(`Saved screenshot to ${filename}.`);
      response.setStructuredContent({
        format,
        fullPage: request.params.fullPage ?? false,
        byteLength: screenshot.length,
        ...(viewport ? {viewport} : {}),
        filename,
      });
    } else {
      response.attachImage({
        mimeType: `image/${request.params.format}`,
        data: Buffer.from(screenshot).toString('base64'),
      });
      response.setStructuredContent({
        format,
        fullPage: request.params.fullPage ?? false,
        byteLength: screenshot.length,
        ...(viewport ? {viewport} : {}),
        attached: true,
      });
    }
  },
});
