/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {selectFrame} from '../../src/tools/frames.js';

test('select_frame waits for frame debugger reinitialization', async () => {
  const selected = Promise.withResolvers<void>();
  const mainFrame = {
    parentFrame: () => null,
    url: () => 'https://example.test/',
    name: () => '',
  };
  const childFrame = {
    parentFrame: () => mainFrame,
    url: () => 'https://child.example.test/',
    name: () => 'child',
  };
  let settled = false;
  let structured: Record<string, unknown> = {};
  const call = selectFrame
    .handler(
      {params: {frameIdx: 1}},
      {
        appendResponseLine: () => undefined,
        setStructuredContent: (value: Record<string, unknown>) => {
          structured = value;
        },
      } as never,
      {
        getSelectedPage: () => ({frames: () => [mainFrame, childFrame]}),
        getSelectedFrame: () => mainFrame,
        selectFrame: () => selected.promise,
      } as never,
    )
    .finally(() => {
      settled = true;
    });

  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(settled, false);
  selected.resolve();
  await call;
  assert.equal(settled, true);
  assert.deepEqual(structured.selectedFrame, {
    frameIdx: 1,
    url: 'https://child.example.test/',
    name: 'child',
    isMainFrame: false,
  });
});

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
    },
  });
});
