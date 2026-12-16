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
import {
  getWebSocketMessages,
  listWebSocketConnections,
} from '../../src/tools/websocket.js';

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

test('list_websocket_connections emits captureJustStarted and totalUnfiltered only when applicable', async () => {
  const wsA = {
    connection: {
      requestId: 'ws-a',
      url: 'wss://example.test/chat',
      status: 'open' as const,
      createdAt: 1,
    },
    frames: [],
    version: 0,
  };
  const wsB = {
    connection: {
      requestId: 'ws-b',
      url: 'wss://example.test/metrics',
      status: 'closed' as const,
      createdAt: 2,
    },
    frames: [],
    version: 0,
  };

  let justStarted = true;
  const run = async (params: Record<string, unknown>, list = [wsA, wsB]) => {
    const structured: Record<string, unknown> = {};
    let summary = '';
    await listWebSocketConnections.handler(
      {params} as never,
      {
        appendResponseLine: () => undefined,
        setSummary: (value: string) => {
          summary = value;
        },
        setStructuredContent: (value: Record<string, unknown>) =>
          Object.assign(structured, value),
      } as never,
      {
        consumeWebSocketCaptureJustStarted: () => {
          const val = justStarted;
          justStarted = false;
          return val;
        },
        getWebSocketConnections: () => list,
        getWebSocketStableId: (ws: typeof wsA) => (ws === wsA ? 101 : 102),
      } as never,
    );
    return {structured, summary};
  };

  // First call: capture just started, empty list
  const first = await run({}, []);
  assert.equal(first.structured.captureJustStarted, true);
  assert.equal('totalUnfiltered' in first.structured, false);
  assert.match(first.summary, /0 connections, capture just started/);

  // Second call: normal unfiltered list omits both exception/filter-only fields
  const second = await run({}, [wsA, wsB]);
  assert.equal('captureJustStarted' in second.structured, false);
  assert.equal('totalUnfiltered' in second.structured, false);
  assert.equal(second.summary, '2 connections, 1 open');

  // Filtered call that hides a connection includes totalUnfiltered
  const filtered = await run({urlFilter: 'chat'}, [wsA, wsB]);
  assert.equal(filtered.structured.totalUnfiltered, 2);
  assert.equal((filtered.structured.connections as unknown[]).length, 1);

  // Filtered call that matches everything omits totalUnfiltered
  const allMatched = await run({urlFilter: 'example.test'}, [wsA, wsB]);
  assert.equal('totalUnfiltered' in allMatched.structured, false);
});
