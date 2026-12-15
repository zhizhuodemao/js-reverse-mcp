/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {zod} from '../../src/third_party/index.js';
import {ToolError} from '../../src/ToolError.js';
import {getRequestInitiator} from '../../src/tools/execution.js';
import {listNetworkRequests} from '../../src/tools/network.js';
import {getWebSocketMessages} from '../../src/tools/websocket.js';

test('positive integer resource IDs reject 0, negatives, and decimals while allowing 0-based indices', () => {
  const networkSchema = zod.object(listNetworkRequests.schema);
  assert.throws(() => networkSchema.parse({reqid: 0}));
  assert.throws(() => networkSchema.parse({reqid: -1}));
  assert.throws(() => networkSchema.parse({reqid: 1.5}));
  assert.equal(networkSchema.parse({reqid: 1}).reqid, 1);
  assert.equal(networkSchema.parse({pageIdx: 0}).pageIdx, 0);

  const wsSchema = zod.object(getWebSocketMessages.schema);
  assert.throws(() => wsSchema.parse({wsid: 0}));
  assert.equal(wsSchema.parse({wsid: 1, frameIndex: 0}).frameIndex, 0);

  const initiatorSchema = zod.object(getRequestInitiator.schema);
  assert.throws(() => initiatorSchema.parse({requestId: 0}));
  assert.equal(initiatorSchema.parse({requestId: 1}).requestId, 1);
});

test('list_network_requests rejects incompatible mode parameter combinations', async () => {
  const schema = zod.object(listNetworkRequests.schema);
  const noopRes = {
    appendResponseLine: () => undefined,
    setStructuredContent: () => undefined,
  } as never;

  for (const invalid of [
    {outputPart: 'responseBody'},
    {confirmOverwrite: true},
    {reqid: 1, urlFilter: '/api'},
    {reqid: 1, cookieName: 'sid'},
  ]) {
    await assert.rejects(
      listNetworkRequests.handler(
        {params: schema.parse(invalid)},
        noopRes,
        {} as never,
      ),
      (error: unknown) =>
        error instanceof ToolError && error.code === 'INVALID_ARGUMENT',
    );
  }
});
