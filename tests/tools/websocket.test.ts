/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  analyzeWebSocketFramesV2,
  getHead4B,
} from '../../src/domains/websocket/analyzeTraffic.js';
import {ToolError} from '../../src/ToolError.js';
import {getWebSocketMessages} from '../../src/tools/websocket.js';

test('WebSocket traffic summary cache is read and written with frame version', async () => {
  const cacheReads: Array<[number, number]> = [];
  const cacheWrites: Array<[number, number]> = [];
  const lines: string[] = [];
  const ws = {
    connection: {
      requestId: 'ws-1',
      url: 'wss://example.test/socket',
      status: 'open',
      createdAt: 0,
    },
    version: 7,
    frames: [
      {
        index: 11,
        requestId: 'ws-1',
        direction: 'received',
        timestamp: 1,
        opcode: 1,
        payloadData: '{"ok":true}',
        payloadBytes: 11,
      },
    ],
  };

  await getWebSocketMessages.handler(
    {
      params: {
        wsid: 3,
        analyze: false,
        groupId: 'A',
        pageSize: 10,
        includePayload: false,
      },
    },
    {
      appendResponseLine: (line: string) => lines.push(line),
      setStructuredContent: () => undefined,
    } as never,
    {
      getWebSocketById: () => ws,
      getCachedTrafficSummary: (wsid: number, version: number) => {
        cacheReads.push([wsid, version]);
        return undefined;
      },
      cacheTrafficSummary: (wsid: number, version: number) => {
        cacheWrites.push([wsid, version]);
      },
    } as never,
  );

  assert.deepEqual(cacheReads, [[3, 7]]);
  assert.deepEqual(cacheWrites, [[3, 7]]);
  assert.match(lines.join('\n'), /Group A Messages/);
});

test('WebSocket message pagination rejects an out-of-range empty page', async () => {
  await assert.rejects(
    getWebSocketMessages.handler(
      {
        params: {
          wsid: 3,
          analyze: false,
          pageIdx: 1,
          pageSize: 10,
          includePayload: false,
        },
      },
      {appendResponseLine: () => undefined} as never,
      {
        getWebSocketById: () => ({
          connection: {
            requestId: 'ws-1',
            url: 'wss://example.test/socket',
            status: 'open',
            createdAt: 0,
          },
          version: 1,
          frames: [],
        }),
      } as never,
    ),
    (error: unknown) =>
      error instanceof ToolError && error.code === 'INVALID_ARGUMENT',
  );
});

test('WebSocket frame eviction reports a stable not-found error', async () => {
  await assert.rejects(
    getWebSocketMessages.handler(
      {
        params: {
          wsid: 3,
          analyze: false,
          frameIndex: 99,
          includePayload: false,
        },
      },
      {appendResponseLine: () => undefined} as never,
      {
        getWebSocketById: () => ({
          connection: {
            requestId: 'ws-1',
            url: 'wss://example.test/socket',
            status: 'open',
            createdAt: 0,
          },
          version: 1,
          frames: [],
        }),
      } as never,
    ),
    (error: unknown) =>
      error instanceof ToolError && error.code === 'NOT_FOUND',
  );
});

test('get_websocket_messages rejects mutually exclusive mode parameters', async () => {
  for (const params of [
    {wsid: 3, analyze: true, frameIndex: 0, includePayload: false},
    {
      wsid: 3,
      analyze: false,
      frameIndex: 0,
      pageSize: 10,
      includePayload: false,
    },
    {wsid: 3, analyze: true, groupId: 'A', includePayload: false},
    {wsid: 3, analyze: true, includePayload: true},
  ]) {
    await assert.rejects(
      getWebSocketMessages.handler(
        {params} as never,
        {appendResponseLine: () => undefined} as never,
        {} as never,
      ),
      (error: unknown) =>
        error instanceof ToolError && error.code === 'INVALID_ARGUMENT',
    );
  }
});

test('WebSocket group IDs stay stable by first-seen order when later frames change counts', () => {
  const mk = (index: number, payloadData: string) => ({
    requestId: 'ws-1',
    index,
    timestamp: index * 10,
    direction: 'received' as const,
    opcode: 1,
    payloadData,
    payloadBytes: Buffer.byteLength(payloadData, 'utf8'),
  });

  const first = analyzeWebSocketFramesV2(
    [mk(0, 'AAAA-1'), mk(1, 'AAAA-2'), mk(2, 'BBBB-1')],
    1,
    'wss://example.test/ws',
  );
  assert.equal(first.groups[0].id, 'A');
  assert.equal(first.groups[0].head4B, '41414141');
  assert.equal(first.groups[1].id, 'B');
  assert.equal(first.groups[1].head4B, '42424242');

  // Add more BBBB frames so BBBB overtakes AAAA in count.
  const second = analyzeWebSocketFramesV2(
    [
      mk(0, 'AAAA-1'),
      mk(1, 'AAAA-2'),
      mk(2, 'BBBB-1'),
      mk(3, 'BBBB-2'),
      mk(4, 'BBBB-3'),
    ],
    1,
    'wss://example.test/ws',
  );
  // Display order is still highest-count first (BBBB), but IDs remain stable!
  assert.equal(second.groups[0].head4B, '42424242');
  assert.equal(second.groups[0].id, 'B');
  assert.equal(second.groups[1].head4B, '41414141');
  assert.equal(second.groups[1].id, 'A');
  assert.deepEqual(second.groupToIndices.get('A'), [0, 1]);
  assert.deepEqual(second.groupToIndices.get('B'), [2, 3, 4]);
});

test('WebSocket getHead4B uses first 4 UTF-8 bytes for multibyte text frames', () => {
  assert.equal(getHead4B('中文ab', 1), 'e4b8ade6');
  assert.equal(getHead4B('中文cd', 1), 'e4b8ade6');
  const mk = (index: number, payloadData: string) => ({
    requestId: 'ws-1',
    index,
    timestamp: index * 10,
    direction: 'sent' as const,
    opcode: 1,
    payloadData,
    payloadBytes: Buffer.byteLength(payloadData, 'utf8'),
  });
  const summary = analyzeWebSocketFramesV2(
    [mk(0, '中文ab'), mk(1, '中文cd')],
    1,
    'wss://example.test/ws',
  );
  assert.equal(summary.groups.length, 1);
  assert.equal(summary.groups[0].id, 'A');
  assert.equal(summary.groups[0].head4B, 'e4b8ade6');
  assert.equal(summary.groups[0].count, 2);
});
