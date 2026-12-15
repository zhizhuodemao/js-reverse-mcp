/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {McpContext} from '../src/McpContext.js';
import {McpResponse} from '../src/McpResponse.js';

test('empty page list renders cleanly without reading a selected page', async () => {
  const context = {
    createPagesSnapshot: async () => [],
    getPages: () => [],
    getSelectedFrame: () => {
      throw new Error('should not be called when no pages exist');
    },
    getSelectedPage: () => {
      throw new Error('should not be called when no pages exist');
    },
  } as unknown as McpContext;

  const response = new McpResponse();
  response.setIncludePages(true);
  await response.handle('select_page', context);
  assert.deepEqual(
    (response.createStructuredContent('select_page').data as {pages: unknown[]})
      .pages,
    [],
  );
});
