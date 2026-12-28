/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CdpSessionProvider} from '../src/CdpSessionProvider.js';
import {
  MAX_IN_FLIGHT_BODY_CAPTURES,
  NetworkCollector,
  responseBodyCacheSymbol,
} from '../src/PageCollector.js';
import type {
  BrowserContext,
  HTTPRequest,
  Page,
} from '../src/third_party/index.js';

// Mirror of MAX_RETAINED_REQUESTS in PageCollector.ts (the FIFO cap is module
// private). Keep in sync if the source constant changes.
const FIFO_CAP = 5000;

function createFakePage(): {page: Page; mainFrame: object} {
  const listeners = new Map<string, Array<(arg: unknown) => void>>();
  const mainFrame = {id: 'main'};
  const page = {
    on(event: string, cb: (arg: unknown) => void) {
      const arr = listeners.get(event) ?? [];
      arr.push(cb);
      listeners.set(event, arr);
      return page;
    },
    off() {
      return page;
    },
    mainFrame: () => mainFrame,
    emit(event: string, arg: unknown) {
      for (const cb of listeners.get(event) ?? []) {
        cb(arg);
      }
    },
  };
  return {page: page as unknown as Page, mainFrame};
}

function createFakeRequest(url: string, frame: object): HTTPRequest {
  return {
    url: () => url,
    method: () => 'POST',
    isNavigationRequest: () => false,
    frame: () => frame,
  } as unknown as HTTPRequest;
}

// A request whose response body the collector will eagerly cache on
// 'requestfinished', counting `bodyLen` bytes against the page's body budget.
// frame().page() returns the page so the budget WeakMap keys correctly.
function createFakeRequestWithResponse(
  url: string,
  page: Page,
  bodyLen: number,
): HTTPRequest {
  const buffer = Buffer.alloc(bodyLen, 0x61);
  const frame = {page: () => page};
  return {
    url: () => url,
    method: () => 'POST',
    isNavigationRequest: () => false,
    frame: () => frame,
    response: async () => ({
      headers: () => ({'content-length': String(bodyLen)}),
      body: async () => buffer,
    }),
  } as unknown as HTTPRequest;
}

function createFakeWorkerRequestWithResponse(
  url: string,
  bodyLen: number,
): HTTPRequest {
  const buffer = Buffer.alloc(bodyLen, 0x61);
  return {
    url: () => url,
    method: () => 'GET',
    isNavigationRequest: () => false,
    frame: () => {
      throw new Error('service worker requests have no frame');
    },
    response: async () => ({
      headers: () => ({'content-length': String(bodyLen)}),
      body: async () => buffer,
    }),
  } as unknown as HTTPRequest;
}

function createDeferredBodyRequest(
  url: string,
  page: Page,
  onBodyStarted: () => void,
  contentLength?: number,
): {request: HTTPRequest; resolveBody: (buffer: Buffer) => void} {
  const deferred = Promise.withResolvers<Buffer>();
  const frame = {page: () => page};
  return {
    request: {
      url: () => url,
      method: () => 'GET',
      isNavigationRequest: () => false,
      frame: () => frame,
      response: async () => ({
        headers: () =>
          contentLength === undefined
            ? {}
            : {'content-length': String(contentLength)},
        body: () => {
          onBodyStarted();
          return deferred.promise;
        },
      }),
    } as unknown as HTTPRequest,
    resolveBody: deferred.resolve,
  };
}

function createCollector(): NetworkCollector {
  return new NetworkCollector(
    {} as unknown as BrowserContext,
    {} as unknown as CdpSessionProvider,
  );
}

function createFakeCdpSession(
  sendImpl: (method: string, params?: unknown) => Promise<unknown> = async () =>
    undefined,
) {
  const handlers = new Map<string, Array<(payload: unknown) => void>>();
  const session = {
    on(event: string, cb: (payload: unknown) => void) {
      const arr = handlers.get(event) ?? [];
      arr.push(cb);
      handlers.set(event, arr);
      return session;
    },
    off(event: string, cb: (payload: unknown) => void) {
      const arr = handlers.get(event);
      if (arr) {
        handlers.set(
          event,
          arr.filter(listener => listener !== cb),
        );
      }
      return session;
    },
    send: sendImpl,
    emit(event: string, payload: unknown) {
      for (const cb of handlers.get(event) ?? []) {
        cb(payload);
      }
    },
  };
  return {handlers, session};
}

const flushMicrotasks = () => new Promise(resolve => setTimeout(resolve, 0));

test('requests survive navigation (FIFO is navigation-agnostic)', () => {
  const collector = createCollector();
  const {page, mainFrame} = createFakePage();
  collector.addPage(page);
  const emit = (event: string, arg: unknown) =>
    (page as unknown as {emit(e: string, a: unknown): void}).emit(event, arg);

  // A request that already fired (e.g. the POST that triggers a redirect).
  const subframe = {id: 'sub'};
  const bundle = createFakeRequest('https://x/assets/js/bundle', subframe);
  emit('request', bundle);

  // Navigation no longer splits or trims the queue, so the request stays
  // inspectable however many times the main frame navigates afterwards.
  for (let i = 0; i < 5; i++) {
    emit('framenavigated', mainFrame);
  }

  assert.ok(
    collector.getData(page).includes(bundle),
    'request should stay inspectable after navigations',
  );
});

test('evicts the oldest request once past the FIFO cap', () => {
  const collector = createCollector();
  const {page} = createFakePage();
  collector.addPage(page);
  const emit = (event: string, arg: unknown) =>
    (page as unknown as {emit(e: string, a: unknown): void}).emit(event, arg);
  const subframe = {id: 'sub'};

  let firstReq: HTTPRequest | undefined;
  let lastReq: HTTPRequest | undefined;

  // Emit more than the cap; the oldest beyond the cap roll off, newest stay.
  const total = FIFO_CAP + 500;
  for (let i = 0; i < total; i++) {
    const req = createFakeRequest(`https://x/r${i}`, subframe);
    if (i === 0) {
      firstReq = req;
    }
    if (i === total - 1) {
      lastReq = req;
    }
    emit('request', req);
  }

  const all = collector.getData(page);
  assert.equal(all.length, FIFO_CAP, 'queue should be capped at the FIFO cap');
  assert.ok(
    !all.includes(firstReq as HTTPRequest),
    'the oldest request should be evicted',
  );
  assert.ok(
    all.includes(lastReq as HTTPRequest),
    'the newest request should be retained',
  );
});

test('clear() empties the queue and reports + releases the body budget', async () => {
  const collector = createCollector();
  const {page} = createFakePage();
  collector.addPage(page);
  const emit = (event: string, arg: unknown) =>
    (page as unknown as {emit(e: string, a: unknown): void}).emit(event, arg);

  const req = createFakeRequestWithResponse('https://x/api', page, 1234);
  emit('request', req);
  emit('requestfinished', req);
  // Wait for the eager body capture (fire-and-forget) to count its bytes.
  await (req as unknown as {[responseBodyCacheSymbol]: Promise<unknown>})[
    responseBodyCacheSymbol
  ];

  const result = collector.clear(page);
  assert.equal(
    result.requestCount,
    1,
    'should report the cleared request count',
  );
  assert.equal(
    result.reclaimedBytes,
    1234,
    'should report the released body budget',
  );
  assert.equal(
    collector.getData(page).length,
    0,
    'queue should be empty after clear',
  );
});

test('a body that resolves after clear is invalidated and cannot refill the budget', async () => {
  const collector = createCollector();
  const {page} = createFakePage();
  collector.addPage(page);
  const emit = (event: string, arg: unknown) =>
    (page as unknown as {emit(e: string, a: unknown): void}).emit(event, arg);

  const {promise: bodyPromise, resolve: resolveBody} =
    Promise.withResolvers<Buffer>();
  const frame = {page: () => page};
  const req = {
    url: () => 'https://x/slow',
    method: () => 'GET',
    isNavigationRequest: () => false,
    frame: () => frame,
    response: async () => ({
      headers: () => ({'content-length': '1234'}),
      body: () => bodyPromise,
    }),
  } as unknown as HTTPRequest;

  emit('request', req);
  emit('requestfinished', req);
  const capture = (
    req as unknown as {[responseBodyCacheSymbol]: Promise<unknown>}
  )[responseBodyCacheSymbol];

  assert.deepEqual(collector.clear(page), {
    requestCount: 1,
    reclaimedBytes: 0,
  });
  resolveBody(Buffer.alloc(1234));
  assert.deepEqual(await capture, {
    ok: 'skipped',
    reason: 'response body cache generation was invalidated',
  });
  assert.equal(
    collector.clear(page).reclaimedBytes,
    0,
    'late capture must not refill a cleared cache generation',
  );
});

test('response body capture bounds unknown-length in-flight allocations', async () => {
  const collector = createCollector();
  const {page} = createFakePage();
  await collector.addPage(page);
  const emit = (event: string, arg: unknown) =>
    (page as unknown as {emit(e: string, a: unknown): void}).emit(event, arg);

  let bodyStarts = 0;
  const deferred = Array.from(
    {length: MAX_IN_FLIGHT_BODY_CAPTURES + 1},
    (_, index) =>
      createDeferredBodyRequest(
        `https://x/pending-${index}`,
        page,
        () => bodyStarts++,
      ),
  );
  for (const {request} of deferred) {
    emit('request', request);
    emit('requestfinished', request);
  }
  await flushMicrotasks();

  assert.equal(bodyStarts, MAX_IN_FLIGHT_BODY_CAPTURES);
  const overflow = deferred.at(-1)!.request as unknown as {
    [responseBodyCacheSymbol]: Promise<unknown>;
  };
  assert.deepEqual(await overflow[responseBodyCacheSymbol], {
    ok: 'skipped',
    reason: 'page cache capture capacity exhausted',
  });

  for (const entry of deferred.slice(0, MAX_IN_FLIGHT_BODY_CAPTURES)) {
    entry.resolveBody(Buffer.from('x'));
  }
  await Promise.all(
    deferred.slice(0, MAX_IN_FLIGHT_BODY_CAPTURES).map(
      ({request}) =>
        (
          request as unknown as {
            [responseBodyCacheSymbol]: Promise<unknown>;
          }
        )[responseBodyCacheSymbol],
    ),
  );
});

test('clear invalidates captures without releasing their in-flight slots early', async () => {
  const collector = createCollector();
  const {page} = createFakePage();
  await collector.addPage(page);
  const emit = (event: string, arg: unknown) =>
    (page as unknown as {emit(e: string, a: unknown): void}).emit(event, arg);

  let bodyStarts = 0;
  const pending = Array.from(
    {length: MAX_IN_FLIGHT_BODY_CAPTURES},
    (_, index) =>
      createDeferredBodyRequest(
        `https://x/old-${index}`,
        page,
        () => bodyStarts++,
        1,
      ),
  );
  const oldCaptures: Array<Promise<unknown>> = [];
  for (const {request} of pending) {
    emit('request', request);
    emit('requestfinished', request);
    oldCaptures.push(
      (
        request as unknown as {
          [responseBodyCacheSymbol]: Promise<unknown>;
        }
      )[responseBodyCacheSymbol],
    );
  }
  await flushMicrotasks();
  assert.equal(bodyStarts, MAX_IN_FLIGHT_BODY_CAPTURES);

  collector.clear(page);
  const blocked = createDeferredBodyRequest(
    'https://x/new-before-drain',
    page,
    () => bodyStarts++,
    1,
  );
  emit('request', blocked.request);
  emit('requestfinished', blocked.request);
  assert.deepEqual(
    await (
      blocked.request as unknown as {
        [responseBodyCacheSymbol]: Promise<unknown>;
      }
    )[responseBodyCacheSymbol],
    {ok: 'skipped', reason: 'page cache capture capacity exhausted'},
  );
  assert.equal(bodyStarts, MAX_IN_FLIGHT_BODY_CAPTURES);

  for (const entry of pending) {
    entry.resolveBody(Buffer.from('x'));
  }
  await Promise.all(oldCaptures);

  const admitted = createDeferredBodyRequest(
    'https://x/new-after-drain',
    page,
    () => bodyStarts++,
    1,
  );
  emit('request', admitted.request);
  emit('requestfinished', admitted.request);
  await flushMicrotasks();
  assert.equal(bodyStarts, MAX_IN_FLIGHT_BODY_CAPTURES + 1);
  admitted.resolveBody(Buffer.from('x'));
  await (
    admitted.request as unknown as {
      [responseBodyCacheSymbol]: Promise<unknown>;
    }
  )[responseBodyCacheSymbol];
});

test('frame-less worker responses still count against their collector page budget', async () => {
  const collector = createCollector();
  const {page} = createFakePage();
  collector.addPage(page);
  const emit = (event: string, arg: unknown) =>
    (page as unknown as {emit(e: string, a: unknown): void}).emit(event, arg);
  const req = createFakeWorkerRequestWithResponse(
    'https://x/worker-resource',
    321,
  );

  emit('request', req);
  emit('requestfinished', req);
  await (req as unknown as {[responseBodyCacheSymbol]: Promise<unknown>})[
    responseBodyCacheSymbol
  ];

  assert.equal(collector.clear(page).reclaimedBytes, 321);
});

test('FIFO eviction reclaims the evicted request body budget (no ratchet)', async () => {
  const collector = createCollector();
  const {page} = createFakePage();
  collector.addPage(page);
  const emit = (event: string, arg: unknown) =>
    (page as unknown as {emit(e: string, a: unknown): void}).emit(event, arg);
  const subframe = {id: 'sub'};

  // A request with a cached 1000-byte body, counted against the budget.
  const withBody = createFakeRequestWithResponse('https://x/r0', page, 1000);
  emit('request', withBody);
  emit('requestfinished', withBody);
  await (withBody as unknown as {[responseBodyCacheSymbol]: Promise<unknown>})[
    responseBodyCacheSymbol
  ];

  // Push exactly FIFO_CAP more requests so the body request rolls off the tail.
  for (let i = 0; i < FIFO_CAP; i++) {
    emit('request', createFakeRequest(`https://x/d${i}`, subframe));
  }
  assert.ok(
    !collector.getData(page).includes(withBody),
    'the body request should have been evicted',
  );

  // A new request adds 50 bytes. If eviction reclaimed the 1000 bytes, the
  // budget now holds only these 50; if it ratcheted, it would hold 1050.
  const newBody = createFakeRequestWithResponse('https://x/rn', page, 50);
  emit('request', newBody);
  emit('requestfinished', newBody);
  await (newBody as unknown as {[responseBodyCacheSymbol]: Promise<unknown>})[
    responseBodyCacheSymbol
  ];

  assert.equal(
    collector.clear(page).reclaimedBytes,
    50,
    'evicted request bytes must be reclaimed, not ratcheted',
  );
});

test('getInitiator recovers via URL+method when the requestId mapping lost the race', async () => {
  const {page} = createFakePage();
  const {session: cdp} = createFakeCdpSession();
  const collector = new NetworkCollector(
    {pages: () => [page]} as unknown as BrowserContext,
    {getSession: async () => cdp} as unknown as CdpSessionProvider,
  );
  collector.addPage(page);
  await collector.initCdp();
  await flushMicrotasks(); // let the fire-and-forget CDP setup finish

  // The CDP requestWillBeSent event arrives before the Playwright request is in
  // storage, so the requestId mapping never tags the request object.
  cdp.emit('Network.requestWillBeSent', {
    requestId: 'req-1',
    request: {url: 'https://x/api', method: 'POST'},
    initiator: {
      type: 'script',
      stack: {
        callFrames: [
          {
            functionName: 'doFetch',
            scriptId: '1',
            url: 'https://x/page1.html',
            lineNumber: 1,
            columnNumber: 1,
          },
        ],
      },
    },
  });

  // createFakeRequest uses method POST; cdpRequestIdSymbol was never set, so the
  // requestId path yields nothing and the URL+method fallback must recover it.
  const request = createFakeRequest('https://x/api', {id: 'sub'});
  const initiator = collector.getInitiator(page, request);

  assert.ok(
    initiator,
    'initiator should be recovered via the URL+method fallback',
  );
  assert.equal(initiator?.type, 'script');
  assert.equal(initiator?.stack?.callFrames[0].functionName, 'doFetch');
});

test('getInitiator never misattributes repeated URLs across pre-CDP and post-CDP requests', async () => {
  const {page} = createFakePage();
  const {session: cdp} = createFakeCdpSession();
  const collector = new NetworkCollector(
    {pages: () => [page]} as unknown as BrowserContext,
    {getSession: async () => cdp} as unknown as CdpSessionProvider,
  );
  await collector.addPage(page);
  const emitPage = (event: string, arg: unknown) =>
    (page as unknown as {emit(e: string, a: unknown): void}).emit(event, arg);

  // Request 1 fires BEFORE CDP Network.enable.
  const req1 = createFakeRequest('https://x/same', {id: 'r1'});
  emitPage('request', req1);
  await collector.initCdp();
  assert.equal(collector.getInitiator(page, req1), undefined);

  // Request 2 fires AFTER CDP Network.enable with the exact same URL+method.
  const req2 = createFakeRequest('https://x/same', {id: 'r2'});
  emitPage('request', req2);
  cdp.emit('Network.requestWillBeSent', {
    requestId: 'cdp-2',
    request: {url: 'https://x/same', method: 'POST'},
    initiator: {
      type: 'script',
      stack: {
        callFrames: [
          {
            functionName: 'secondFixture',
            scriptId: '1',
            url: 'https://x/app.js',
            lineNumber: 2,
            columnNumber: 1,
          },
        ],
      },
    },
  });

  // Request 3 fires AFTER Request 2 with the exact same URL+method.
  const req3 = createFakeRequest('https://x/same', {id: 'r3'});
  emitPage('request', req3);
  cdp.emit('Network.requestWillBeSent', {
    requestId: 'cdp-3',
    request: {url: 'https://x/same', method: 'POST'},
    initiator: {
      type: 'script',
      stack: {
        callFrames: [
          {
            functionName: 'thirdFixture',
            scriptId: '1',
            url: 'https://x/app.js',
            lineNumber: 3,
            columnNumber: 1,
          },
        ],
      },
    },
  });

  assert.equal(
    collector.getInitiator(page, req1),
    undefined,
    'pre-CDP request must stay undefined and never steal later initiators',
  );
  assert.equal(
    collector.getInitiator(page, req2)?.stack?.callFrames[0].functionName,
    'secondFixture',
    'req2 must retain its own initiator after req3 arrives',
  );
  assert.equal(
    collector.getInitiator(page, req3)?.stack?.callFrames[0].functionName,
    'thirdFixture',
  );
});

test('pending initiator counter decrements on claim and resets on clear past 5000 requests', async () => {
  const {page} = createFakePage();
  const {session: cdp} = createFakeCdpSession();
  const collector = new NetworkCollector(
    {pages: () => [page]} as unknown as BrowserContext,
    {getSession: async () => cdp} as unknown as CdpSessionProvider,
  );
  await collector.addPage(page);
  await collector.initCdp();
  const emitPage = (event: string, arg: unknown) =>
    (page as unknown as {emit(e: string, a: unknown): void}).emit(event, arg);

  // Emit 5005 pairs where CDP arrives BEFORE Playwright request and is claimed.
  for (let i = 1; i <= 5005; i++) {
    cdp.emit('Network.requestWillBeSent', {
      requestId: `cdp-${i}`,
      request: {url: 'https://x/loop', method: 'POST'},
      initiator: {type: 'script', url: `https://x/s-${i}.js`},
    });
    const req = createFakeRequest('https://x/loop', {id: `r-${i}`});
    emitPage('request', req);
    if (i >= 5000) {
      assert.equal(
        collector.getInitiator(page, req)?.url,
        `https://x/s-${i}.js`,
        `request ${i} should retain its initiator`,
      );
    }
  }

  collector.clear(page);
  cdp.emit('Network.requestWillBeSent', {
    requestId: 'cdp-after-clear',
    request: {url: 'https://x/loop', method: 'POST'},
    initiator: {type: 'script', url: 'https://x/after-clear.js'},
  });
  const afterReq = createFakeRequest('https://x/loop', {id: 'r-after'});
  emitPage('request', afterReq);
  assert.equal(
    collector.getInitiator(page, afterReq)?.url,
    'https://x/after-clear.js',
  );
});

test('network CDP initialization is deduplicated and does not resolve before ready', async () => {
  const {page} = createFakePage();
  const enabled = Promise.withResolvers<void>();
  let enableCalls = 0;
  let sessionCalls = 0;
  const {session} = createFakeCdpSession(async method => {
    if (method === 'Network.enable') {
      enableCalls++;
      await enabled.promise;
    }
  });
  const collector = new NetworkCollector(
    {
      pages: () => [page],
      on: () => undefined,
      off: () => undefined,
    } as unknown as BrowserContext,
    {
      getSession: async () => {
        sessionCalls++;
        return session as never;
      },
    } as unknown as CdpSessionProvider,
  );
  await collector.addPage(page);

  let settled = false;
  const first = collector.initCdp();
  const second = collector.initCdp();
  void Promise.all([first, second]).finally(() => {
    settled = true;
  });
  await flushMicrotasks();

  assert.equal(sessionCalls, 1);
  assert.equal(enableCalls, 1);
  assert.equal(settled, false);
  enabled.resolve();
  await Promise.all([first, second]);
  assert.equal(settled, true);
});

test('network CDP initialization rolls back listeners and retries after failure', async () => {
  const {page} = createFakePage();
  let enableCalls = 0;
  const {handlers, session} = createFakeCdpSession(async method => {
    if (method === 'Network.enable' && ++enableCalls === 1) {
      throw new Error('transient Network.enable failure');
    }
  });
  const collector = new NetworkCollector(
    {
      pages: () => [page],
      on: () => undefined,
      off: () => undefined,
    } as unknown as BrowserContext,
    {getSession: async () => session as never} as unknown as CdpSessionProvider,
  );
  await collector.addPage(page);

  await assert.rejects(collector.initCdp(), /transient Network.enable failure/);
  assert.equal(handlers.get('Network.requestWillBeSent')?.length ?? 0, 0);

  await collector.initCdp();
  assert.equal(enableCalls, 2);
  assert.equal(handlers.get('Network.requestWillBeSent')?.length, 1);
});

test('disposing during network CDP setup removes listeners after setup drains', async () => {
  const {page} = createFakePage();
  const enabled = Promise.withResolvers<void>();
  const {handlers, session} = createFakeCdpSession(async method => {
    if (method === 'Network.enable') {
      await enabled.promise;
    }
  });
  const collector = new NetworkCollector(
    {
      pages: () => [page],
      on: () => undefined,
      off: () => undefined,
    } as unknown as BrowserContext,
    {getSession: async () => session as never} as unknown as CdpSessionProvider,
  );
  await collector.addPage(page);

  const setup = collector.initCdp();
  await flushMicrotasks();
  collector.dispose();
  enabled.resolve();
  await setup;

  assert.equal(handlers.get('Network.requestWillBeSent')?.length ?? 0, 0);
  assert.equal(collector.getData(page).length, 0);
});

test('concurrent new-page setup shares the pending network CDP initialization', async () => {
  const firstPage = createFakePage().page;
  const secondPage = createFakePage().page;
  let pages = [firstPage];
  const secondEnabled = Promise.withResolvers<void>();
  let secondSessionCalls = 0;
  const firstSession = createFakeCdpSession().session;
  const secondSession = createFakeCdpSession(async method => {
    if (method === 'Network.enable') {
      await secondEnabled.promise;
    }
  }).session;
  const collector = new NetworkCollector(
    {
      pages: () => pages,
      on: () => undefined,
      off: () => undefined,
    } as unknown as BrowserContext,
    {
      getSession: async (page: Page) => {
        if (page === secondPage) {
          secondSessionCalls++;
          return secondSession as never;
        }
        return firstSession as never;
      },
    } as unknown as CdpSessionProvider,
  );
  await collector.addPage(firstPage);
  await collector.initCdp();

  pages = [firstPage, secondPage];
  let settled = false;
  const fromEvent = collector.addPage(secondPage);
  const fromExplicitPath = collector.addPage(secondPage).finally(() => {
    settled = true;
  });
  await flushMicrotasks();
  assert.equal(secondSessionCalls, 1);
  assert.equal(settled, false);

  secondEnabled.resolve();
  await Promise.all([fromEvent, fromExplicitPath]);
  assert.equal(settled, true);
});

test('reqids are monotonic across pages and clears while getById stays page-scoped', () => {
  const collector = createCollector();
  const {page: pageA} = createFakePage();
  const {page: pageB} = createFakePage();
  collector.addPage(pageA);
  collector.addPage(pageB);

  const emitA = (req: HTTPRequest) =>
    (pageA as unknown as {emit(e: string, a: unknown): void}).emit(
      'request',
      req,
    );
  const emitB = (req: HTTPRequest) =>
    (pageB as unknown as {emit(e: string, a: unknown): void}).emit(
      'request',
      req,
    );

  const reqA1 = createFakeRequest('https://x/a1', pageA.mainFrame());
  const reqB1 = createFakeRequest('https://x/b1', pageB.mainFrame());
  emitA(reqA1);
  emitB(reqB1);

  const idA1 = collector.getIdForResource(reqA1);
  const idB1 = collector.getIdForResource(reqB1);
  assert.ok(
    idB1 > idA1,
    `Expected monotonic reqid across pages (${idB1} > ${idA1})`,
  );
  assert.equal(collector.getById(pageA, idA1), reqA1);
  assert.throws(() => collector.getById(pageB, idA1), {code: 'NOT_FOUND'});

  collector.clear(pageA);
  const reqA2 = createFakeRequest('https://x/a2', pageA.mainFrame());
  emitA(reqA2);
  const idA2 = collector.getIdForResource(reqA2);
  assert.ok(
    idA2 > idB1,
    `Expected monotonic reqid after clear (${idA2} > ${idB1})`,
  );
});

test('response event captures body eagerly without waiting for requestfinished or calling req.response()', async () => {
  const collector = createCollector();
  const {page} = createFakePage();
  await collector.addPage(page);
  const emit = (event: string, arg: unknown) =>
    (page as unknown as {emit(e: string, a: unknown): void}).emit(event, arg);

  let reqResponseCalls = 0;
  let bodyCalls = 0;
  const payload = Buffer.from('instant-nav-payload');
  const frame = {page: () => page};
  const req = {
    url: () => 'https://x/fo',
    method: () => 'POST',
    isNavigationRequest: () => false,
    frame: () => frame,
    response: async () => {
      reqResponseCalls++;
      return null;
    },
  } as unknown as HTTPRequest;

  const resp = {
    request: () => req,
    status: () => 200,
    headers: () => ({'content-length': String(payload.length)}),
    body: async () => {
      bodyCalls++;
      return payload;
    },
  };

  emit('request', req);
  emit('response', resp);
  // Subsequent requestfinished must dedupe onto the same cached promise.
  emit('requestfinished', req);

  const cached = await (
    req as unknown as {
      [responseBodyCacheSymbol]: Promise<{ok: unknown; buffer?: Buffer}>;
    }
  )[responseBodyCacheSymbol];

  assert.equal(cached.ok, true);
  assert.deepEqual(cached.buffer, payload);
  assert.equal(
    reqResponseCalls,
    0,
    'should not perform extra req.response() RPC',
  );
  assert.equal(bodyCalls, 1, 'should invoke resp.body() exactly once');
});

test('response event skips text/event-stream and 3xx redirect responses cleanly', async () => {
  const collector = createCollector();
  const {page} = createFakePage();
  await collector.addPage(page);
  const emit = (event: string, arg: unknown) =>
    (page as unknown as {emit(e: string, a: unknown): void}).emit(event, arg);

  let bodyCalls = 0;
  const frame = {page: () => page};
  const makePair = (
    url: string,
    status: number,
    headers: Record<string, string>,
  ) => {
    const req = {
      url: () => url,
      method: () => 'GET',
      isNavigationRequest: () => false,
      frame: () => frame,
      response: async () => null,
    } as unknown as HTTPRequest;
    const resp = {
      request: () => req,
      status: () => status,
      headers: () => headers,
      body: async () => {
        bodyCalls++;
        return Buffer.from('should-not-read');
      },
    };
    return {req, resp};
  };

  const sse = makePair('https://x/events', 200, {
    'content-type': 'text/event-stream; charset=utf-8',
  });
  const redir = makePair('https://x/redir', 302, {location: 'https://x/next'});

  emit('request', sse.req);
  emit('response', sse.resp);
  emit('request', redir.req);
  emit('response', redir.resp);

  const sseCached = await (
    sse.req as unknown as {
      [responseBodyCacheSymbol]: Promise<{ok: unknown; reason?: string}>;
    }
  )[responseBodyCacheSymbol];
  const redirCached = await (
    redir.req as unknown as {
      [responseBodyCacheSymbol]: Promise<{ok: unknown; reason?: string}>;
    }
  )[responseBodyCacheSymbol];

  assert.equal(sseCached.ok, 'skipped');
  assert.match(sseCached.reason ?? '', /text\/event-stream/);
  assert.equal(redirCached.ok, 'skipped');
  assert.match(redirCached.reason ?? '', /redirect status 302/);
  assert.equal(bodyCalls, 0);
});
