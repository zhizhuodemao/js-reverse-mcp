/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {zod} from '../../src/third_party/index.js';
import {getRequestInitiator} from '../../src/tools/execution.js';
import {
  getNetworkRequest,
  listNetworkRequests,
  saveNetworkRequest,
} from '../../src/tools/network.js';
import {getWebSocketMessages} from '../../src/tools/websocket.js';

test('positive integer resource IDs reject 0, negatives, and decimals while allowing 0-based indices', () => {
  const getNetworkSchema = zod.object(getNetworkRequest.schema);
  assert.throws(() => getNetworkSchema.parse({reqid: 0}));
  assert.throws(() => getNetworkSchema.parse({reqid: -1}));
  assert.throws(() => getNetworkSchema.parse({reqid: 1.5}));
  assert.equal(getNetworkSchema.parse({reqid: 1}).reqid, 1);

  const listNetworkSchema = zod.object(listNetworkRequests.schema);
  assert.equal(listNetworkSchema.parse({pageIdx: 0}).pageIdx, 0);

  const saveNetworkSchema = zod.object(saveNetworkRequest.schema);
  assert.throws(() =>
    saveNetworkSchema.parse({reqid: 0, filePath: '/tmp/a.json'}),
  );
  assert.equal(
    saveNetworkSchema.parse({reqid: 1, filePath: '/tmp/a.json'}).part,
    'all',
  );

  const wsSchema = zod.object(getWebSocketMessages.schema);
  assert.throws(() => wsSchema.parse({wsid: 0}));
  assert.equal(wsSchema.parse({wsid: 1, frameIndex: 0}).frameIndex, 0);

  const initiatorSchema = zod.object(getRequestInitiator.schema);
  assert.throws(() => initiatorSchema.parse({reqid: 0}));
  assert.equal(initiatorSchema.parse({reqid: 1}).reqid, 1);
});
