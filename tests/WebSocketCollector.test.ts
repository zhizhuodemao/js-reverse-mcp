/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CdpSessionProvider} from '../src/CdpSessionProvider.js';
import {analyzeWebSocketFramesV2} from '../src/domains/websocket/analyzeTraffic.js';
import type {
  BrowserContext,
  CDPSession,
  Page,
} from '../src/third_party/index.js';
import {WebSocketCollector} from '../src/WebSocketCollector.js';

function createFixture(
  limits: {maxFrames: number; maxBytes: number},
  options: {
    send?: (method: string, params?: unknown) => Promise<unknown>;
  } = {},
) {
  const cdpHandlers = new Map<string, Set<(payload: unknown) => void>>();
  const pageHandlers = new Map<string, Set<(payload: unknown) => void>>();
  const contextHandlers = new Map<string, Set<(payload: unknown) => void>>();
  let sessionCalls = 0;
  const session = {
    on(event: string, listener: (payload: unknown) => void) {
      let listeners = cdpHandlers.get(event);
      if (!listeners) {
        listeners = new Set();
        cdpHandlers.set(event, listeners);
      }
      listeners.add(listener);
      return session;
    },
    off(event: string, listener: (payload: unknown) => void) {
      cdpHandlers.get(event)?.delete(listener);
      return session;
    },
    send: options.send ?? (async () => ({})),
    emit(event: string, payload: unknown) {
      for (const listener of cdpHandlers.get(event) ?? []) {
        listener(payload);
      }
    },
  };
  const mainFrame = {};
  const page = {
    on(event: string, listener: (payload: unknown) => void) {
      let listeners = pageHandlers.get(event);
      if (!listeners) {
        listeners = new Set();
        pageHandlers.set(event, listeners);
      }
      listeners.add(listener);
      return page;
    },
    mainFrame: () => mainFrame,
    off(event: string, listener: (payload: unknown) => void) {
      pageHandlers.get(event)?.delete(listener);
      return page;
    },
  } as unknown as Page;
  const collector = new WebSocketCollector(
    {
      pages: () => [page],
      on(event: string, listener: (payload: unknown) => void) {
        let listeners = contextHandlers.get(event);
        if (!listeners) {
          listeners = new Set();
          contextHandlers.set(event, listeners);
        }
        listeners.add(listener);
      },
      off(event: string, listener: (payload: unknown) => void) {
        contextHandlers.get(event)?.delete(listener);
      },
    } as unknown as BrowserContext,
    {
      getSession: async () => {
        sessionCalls++;
        return session as unknown as CDPSession;
      },
    } as unknown as CdpSessionProvider,
    limits,
  );
  return {
    cdpHandlers,
    collector,
    contextHandlers,
    getSessionCalls: () => sessionCalls,
    page,
    pageHandlers,
    session,
  };
}

function createConnection(session: {
  emit(event: string, payload: unknown): void;
}): void {
  session.emit('Network.webSocketCreated', {
    requestId: 'ws-1',
    url: 'wss://example.test/socket',
  });
}

function emitFrame(
  session: {emit(event: string, payload: unknown): void},
  payloadData: string,
  opcode = 1,
): void {
  session.emit('Network.webSocketFrameReceived', {
    requestId: 'ws-1',
    timestamp: 1,
    response: {opcode, payloadData},
  });
}

test('WebSocket frames use stable indices and a count-bounded generation', async () => {
  const {collector, page, session} = createFixture({
    maxFrames: 3,
    maxBytes: 100,
  });
  await collector.addPage(page);
  createConnection(session);

  emitFrame(session, 'one');
  emitFrame(session, 'two');
  emitFrame(session, 'three');
  emitFrame(session, 'four');

  const ws = collector.getData(page)[0];
  assert.deepEqual(
    ws.frames.map(frame => frame.index),
    [1, 2, 3],
  );
  assert.equal(ws.frames.length, 3);
  assert.equal(ws.version, 5, 'four additions plus one eviction');
  assert.ok(
    ws.frames[0].timestamp > 1_700_000_000_000,
    'monotonic CDP timestamp must be calibrated to Unix epoch ms',
  );
});

test('WebSocket persistent groupIds survive frame eviction', async () => {
  const {collector, page, session} = createFixture({
    maxFrames: 3,
    maxBytes: 1000,
  });
  await collector.addPage(page);
  createConnection(session);

  emitFrame(session, 'AAAA-0');
  emitFrame(session, 'BBBB-1');
  emitFrame(session, 'AAAA-2');
  // 4th frame evicts frame 0 (AAAA-0), leaving [BBBB-1, AAAA-2, BBBB-3].
  emitFrame(session, 'BBBB-3');

  const ws = collector.getData(page)[0];
  const summary = analyzeWebSocketFramesV2(
    ws.frames,
    1,
    ws.connection.url,
    undefined,
    ws.groupIds,
  );
  const groupA = summary.groups.find(g => g.id === 'A');
  const groupB = summary.groups.find(g => g.id === 'B');
  assert.equal(groupA?.head4B, '41414141');
  assert.equal(groupB?.head4B, '42424242');
});

test('closed WebSocket connections expire after 3 subsequent navigations with no new sockets', async () => {
  const {collector, page, pageHandlers, session} = createFixture({
    maxFrames: 10,
    maxBytes: 1000,
  });
  await collector.addPage(page);
  createConnection(session);
  session.emit('Network.webSocketClosed', {requestId: 'ws-1', timestamp: 2});

  const commit = () =>
    session.emit('Page.frameNavigated', {frame: {id: 'top'}});
  session.emit('Page.navigatedWithinDocument', {frameId: 'top'});
  session.emit('Page.frameNavigated', {frame: {id: 'child', parentId: 'top'}});
  for (const listener of pageHandlers.get('domcontentloaded') ?? [])
    listener(undefined);
  assert.equal(collector.getData(page).length, 1);

  assert.equal(collector.getData(page, true).length, 1);
  commit();
  assert.equal(collector.getData(page, true).length, 1);
  commit();
  assert.equal(collector.getData(page, true).length, 1);
  commit();
  assert.equal(
    collector.getData(page, true).length,
    0,
    'closed connection must roll out after 3 subsequent navigations',
  );
});

test('WebSocket byte budget uses decoded binary bytes and evicts globally', async () => {
  const {collector, page, session} = createFixture({
    maxFrames: 10,
    maxBytes: 5,
  });
  await collector.addPage(page);
  createConnection(session);

  emitFrame(session, 'AQIDBA==', 2); // 4 decoded bytes, not 8 base64 chars.
  let ws = collector.getData(page)[0];
  assert.equal(ws.frames[0].payloadBytes, 4);
  emitFrame(session, 'xy'); // pushes the page total to 6, evicting frame 0.

  ws = collector.getData(page)[0];
  assert.deepEqual(
    ws.frames.map(frame => frame.index),
    [1],
  );
  assert.equal(ws.frames[0].payloadBytes, 2);
});

test('WebSocket collector disposal detaches CDP and page lifecycle listeners', async () => {
  const {collector, page, session} = createFixture({
    maxFrames: 10,
    maxBytes: 100,
  });
  await collector.addPage(page);
  createConnection(session);
  assert.equal(collector.getData(page).length, 1);

  collector.dispose();
  session.emit('Network.webSocketCreated', {
    requestId: 'ws-after-dispose',
    url: 'wss://example.test/after',
  });
  assert.equal(collector.getData(page).length, 0);
});

test('WebSocket initialization deduplicates and waits for Network.enable', async () => {
  const enabled = Promise.withResolvers<void>();
  let enableCalls = 0;
  const {collector, getSessionCalls} = createFixture(
    {maxFrames: 10, maxBytes: 100},
    {
      send: async method => {
        if (method === 'Network.enable') {
          enableCalls++;
          await enabled.promise;
        }
      },
    },
  );

  let settled = false;
  const first = collector.init();
  const second = collector.init().finally(() => {
    settled = true;
  });
  await new Promise(resolve => setTimeout(resolve, 0));

  assert.equal(getSessionCalls(), 1);
  assert.equal(enableCalls, 1);
  assert.equal(settled, false);
  enabled.resolve();
  await Promise.all([first, second]);
  assert.equal(settled, true);
});

test('concurrent WebSocket addPage calls share one pending setup', async () => {
  const enabled = Promise.withResolvers<void>();
  const {collector, getSessionCalls, page} = createFixture(
    {maxFrames: 10, maxBytes: 100},
    {
      send: async method => {
        if (method === 'Network.enable') {
          await enabled.promise;
        }
      },
    },
  );

  let settled = false;
  const fromPageEvent = collector.addPage(page);
  const fromExplicitPath = collector.addPage(page).finally(() => {
    settled = true;
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(getSessionCalls(), 1);
  assert.equal(settled, false);

  enabled.resolve();
  await Promise.all([fromPageEvent, fromExplicitPath]);
  assert.equal(settled, true);
});

test('WebSocket setup failure rolls back listeners and can be retried', async () => {
  let enableCalls = 0;
  const {cdpHandlers, collector} = createFixture(
    {maxFrames: 10, maxBytes: 100},
    {
      send: async method => {
        if (method === 'Network.enable' && ++enableCalls === 1) {
          throw new Error('transient Network.enable failure');
        }
      },
    },
  );

  await assert.rejects(collector.init(), /transient Network.enable failure/);
  assert.equal(cdpHandlers.get('Network.webSocketCreated')?.size ?? 0, 0);

  await collector.init();
  assert.equal(enableCalls, 2);
  assert.equal(cdpHandlers.get('Network.webSocketCreated')?.size, 1);
});

test('disposing during WebSocket setup removes listeners after setup drains', async () => {
  const enabled = Promise.withResolvers<void>();
  const {cdpHandlers, collector, page} = createFixture(
    {maxFrames: 10, maxBytes: 100},
    {
      send: async method => {
        if (method === 'Network.enable') {
          await enabled.promise;
        }
      },
    },
  );

  const setup = collector.addPage(page);
  await new Promise(resolve => setTimeout(resolve, 0));
  collector.dispose();
  enabled.resolve();
  await setup;

  assert.equal(cdpHandlers.get('Network.webSocketCreated')?.size ?? 0, 0);
  assert.equal(collector.getData(page).length, 0);
});

test('sockets opened before DOMContentLoaded stay in the current document across replaceState and close', async () => {
  const {collector, page, pageHandlers, session} = createFixture({
    maxFrames: 10,
    maxBytes: 1000,
  });
  await collector.addPage(page);
  session.emit('Page.frameNavigated', {frame: {id: 'top'}});
  createConnection(session);
  emitFrame(session, 'before');
  session.emit('Page.navigatedWithinDocument', {frameId: 'top'});
  for (const listener of pageHandlers.get('framenavigated') ?? [])
    listener(page.mainFrame());
  for (const listener of pageHandlers.get('domcontentloaded') ?? [])
    listener(undefined);
  emitFrame(session, 'after');
  assert.equal(collector.getData(page)[0].frames.length, 2);
  session.emit('Page.frameNavigated', {frame: {id: 'top'}});
  createConnection(session);
  session.emit('Network.webSocketClosed', {requestId: 'ws-1', timestamp: 3});
  for (const listener of pageHandlers.get('domcontentloaded') ?? [])
    listener(undefined);
  assert.equal(collector.getData(page)[0].connection.status, 'closed');
  assert.equal(collector.getData(page, true).length, 2);
});

test('wsids are monotonic across pages while getById stays page-scoped', async () => {
  const {
    collector,
    page: pageA,
    session: sessionA,
  } = createFixture({
    maxFrames: 10,
    maxBytes: 1000,
  });
  const {page: pageB, session: sessionB} = createFixture({
    maxFrames: 10,
    maxBytes: 1000,
  });
  const collector2 = new WebSocketCollector(
    {
      pages: () => [pageB],
      on: () => undefined,
      off: () => undefined,
    } as unknown as BrowserContext,
    {
      getSession: async () => sessionB as never,
    } as unknown as CdpSessionProvider,
  );
  await collector.addPage(pageA);
  await collector2.addPage(pageB);
  createConnection(sessionA);
  createConnection(sessionB);

  const wsA = collector.getData(pageA)[0];
  const wsB = collector2.getData(pageB)[0];
  const idA = collector.getIdForResource(wsA);
  const idB = collector2.getIdForResource(wsB);
  assert.ok(
    idB > idA,
    `Expected monotonic wsid across pages (${idB} > ${idA})`,
  );
  assert.equal(collector.getById(pageA, idA), wsA);
  assert.throws(() => collector2.getById(pageB, idA), {code: 'NOT_FOUND'});
});

test('WebSocket opens on 101 or a data frame and ignores late events after close', async () => {
  const {collector, page, session} = createFixture({
    maxFrames: 3,
    maxBytes: 100,
  });
  await collector.addPage(page);
  createConnection(session);
  const status = () => collector.getData(page).at(-1)?.connection.status;
  const handshake = (code: number) =>
    session.emit('Network.webSocketHandshakeResponseReceived', {
      requestId: 'ws-1',
      response: {status: code},
    });
  assert.equal(status(), 'connecting');
  handshake(403);
  assert.equal(status(), 'connecting');
  handshake(101);
  assert.equal(status(), 'open');
  session.emit('Network.webSocketClosed', {requestId: 'ws-1', timestamp: 1});
  handshake(101);
  emitFrame(session, 'late');
  assert.equal(status(), 'closed');
  createConnection(session);
  emitFrame(session, 'first');
  assert.equal(status(), 'open');
});
