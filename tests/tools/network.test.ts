/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {zod} from '../../src/third_party/index.js';
import {getRequestInitiator} from '../../src/tools/debugger.js';
import {listNetworkRequests} from '../../src/tools/network.js';
import {getWebSocketMessages} from '../../src/tools/websocket.js';

test('positive integer resource IDs reject 0, negatives, and decimals while allowing pageIdx=0', () => {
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

test('outputPart defaults to "all" when omitted', () => {
  // Regression: ".default('all').optional()" let undefined short-circuit the
  // default, so omitting outputPart produced undefined and crashed the export.
  const schema = zod.object(listNetworkRequests.schema);
  const parsed = schema.parse({reqid: 1, outputFile: '/tmp/x.json'});

  assert.equal(parsed.outputPart, 'all');
});

test('methods accepts valid HTTP verbs and rejects unknown ones', () => {
  const schema = zod.object(listNetworkRequests.schema);

  const parsed = schema.parse({methods: ['GET', 'POST']});
  assert.deepEqual(parsed.methods, ['GET', 'POST']);

  assert.throws(() => schema.parse({methods: ['FETCH']}));
});

test('methods is unset when omitted (no filtering)', () => {
  const schema = zod.object(listNetworkRequests.schema);
  const parsed = schema.parse({});

  assert.equal(parsed.methods, undefined);
});

test('cookieName trims input and enters Set-Cookie flow mode', () => {
  const schema = zod.object(listNetworkRequests.schema);
  const parsed = schema.parse({cookieName: ' _abck '});

  assert.equal(parsed.cookieName, '_abck');
  assert.equal('cookieRelation' in listNetworkRequests.schema, false);
});

test('cookieName rejects blank input', () => {
  const schema = zod.object(listNetworkRequests.schema);

  assert.throws(() => schema.parse({cookieName: '   '}));
});
