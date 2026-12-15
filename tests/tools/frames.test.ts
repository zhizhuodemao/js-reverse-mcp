/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {listFrames} from '../../src/tools/frames.js';

test('list_frames returns structured pagination when no frames exist', async () => {
  let structured: Record<string, unknown> = {};
  await listFrames.handler(
    {params: {}},
    {
      appendResponseLine: () => undefined,
      setStructuredContent: (value: Record<string, unknown>) => {
        structured = value;
      },
    } as never,
    {
      getSelectedPage: () => ({frames: () => []}),
      getSelectedFrame: () => undefined,
    } as never,
  );
  assert.deepEqual(structured, {
    frames: [],
    pagination: {
      pageIdx: 0,
      pageSize: 20,
      totalItems: 0,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    },
  });
});
