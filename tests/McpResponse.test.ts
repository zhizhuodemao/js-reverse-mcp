/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {McpResponse} from '../src/McpResponse.js';

test('McpResponse renders pure text, images, and structuredContent without browser I/O', () => {
  const response = new McpResponse();
  response.appendResponseLine('First line');
  response.attachImage({data: 'YWJj', mimeType: 'image/png'});
  response.setStructuredContent({answer: 42});

  assert.deepEqual(response.toContent('demo_tool'), [
    {type: 'text', text: '# demo_tool response\nFirst line'},
    {type: 'image', data: 'YWJj', mimeType: 'image/png'},
  ]);
  assert.deepEqual(response.createStructuredContent('demo_tool'), {
    ok: true,
    tool: 'demo_tool',
    summary: 'First line',
    data: {answer: 42},
  });
});
