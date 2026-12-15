/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {selectFrame} from '../../src/tools/frames.js';

test('select_frame returns structured pagination when no frames exist', async () => {
  let structured: Record<string, unknown> = {};
  await selectFrame.handler(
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
