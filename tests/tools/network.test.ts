/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  exportNetworkRequestPart,
  getFormattedRequestBody,
} from '../../src/domains/network/networkCodec.js';
import {formatWebSocketFrameDetail} from '../../src/domains/websocket/renderWebSocket.js';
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
  assert.throws(() => listNetworkSchema.parse({methods: ['get']}));
  assert.deepEqual(listNetworkSchema.parse({methods: ['GET']}).methods, [
    'GET',
  ]);
  assert.match(
    listNetworkRequests.schema.methods.description ?? '',
    /uppercase/i,
  );
  assert.equal(listNetworkSchema.parse({pageIdx: 0}).pageIdx, 0);

  const saveNetworkSchema = zod.object(saveNetworkRequest.schema);
  assert.throws(() =>
    saveNetworkSchema.parse({reqid: 1, filePath: '/tmp/a.json', part: 'bogus'}),
  );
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

test('HTTP and WebSocket previews preserve JSON literals and duplicate keys', async () => {
  const text = '{ "id":9007199254740993, "id":"\\u0041" }';
  const req = {
    postData: () => text,
    headers: () => ({'content-type': 'application/json'}),
  };
  assert.equal(await getFormattedRequestBody(req as never), text);
  const lines = formatWebSocketFrameDetail({
    requestId: 'a',
    index: 0,
    direction: 'sent',
    timestamp: 1,
    opcode: 1,
    payloadBytes: Buffer.byteLength(text),
    payloadData: text,
  });
  assert.equal(lines.at(-1), text);
});

test('queryParams exports inherited object names and repeated keys intact', async () => {
  const req = {
    url: () =>
      'https://example.test/?constructor=A&toString=B&__proto__=one&__proto__=two',
    failure: () => null,
    timing: () => ({responseEnd: 1}),
  };
  const {data} = await exportNetworkRequestPart(req as never, 'queryParams');
  assert.deepEqual(JSON.parse(Buffer.from(data).toString()).params, {
    constructor: 'A',
    toString: 'B',
    ['__proto__']: ['one', 'two'],
  });
});
