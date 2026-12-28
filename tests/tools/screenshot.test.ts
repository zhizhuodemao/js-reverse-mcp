/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {zod} from '../../src/third_party/index.js';
import {screenshot} from '../../src/tools/screenshot.js';

test('take_screenshot reports CSS viewport and devicePixelRatio in text and structuredContent', async () => {
  const schema = zod.object(screenshot.schema);
  const lines: string[] = [];
  let structured: Record<string, unknown> = {};
  let attachedImage: {mimeType: string; data: string} | undefined;

  const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  await screenshot.handler(
    {params: schema.parse({format: 'png'})},
    {
      appendResponseLine: (line: string) => lines.push(line),
      setStructuredContent: (val: Record<string, unknown>) => {
        structured = val;
      },
      attachImage: (img: {mimeType: string; data: string}) => {
        attachedImage = img;
      },
    } as never,
    {
      getSelectedPage: () => ({
        screenshot: async () => pngBytes,
        evaluate: async () => ({
          width: 1280,
          height: 800,
          devicePixelRatio: 2,
        }),
      }),
    } as never,
  );

  assert.equal(attachedImage?.mimeType, 'image/png');
  assert.ok(
    lines.some(line => line.includes('1280x800') && line.includes('2')),
    'response text should report CSS viewport and devicePixelRatio',
  );
  assert.deepEqual(structured, {
    format: 'png',
    fullPage: false,
    byteLength: pngBytes.length,
    viewport: {width: 1280, height: 800, devicePixelRatio: 2},
    attached: true,
  });
});
