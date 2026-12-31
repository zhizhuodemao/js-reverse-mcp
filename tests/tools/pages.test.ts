/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {test} from 'node:test';

import {McpContext} from '../../src/McpContext.js';
import {McpResponse} from '../../src/McpResponse.js';
import type {BrowserContext, Debugger} from '../../src/third_party/index.js';
import {
  closeBrowser,
  closePage,
  listPages,
  navigatePage,
  newPage,
  selectPage,
  waitForNavigationOrPause,
} from '../../src/tools/pages.js';

const runManagedNavigation = <T>(action: () => Promise<T>) => action();

test('waits for navigation when debugger does not pause', async () => {
  const result = await waitForNavigationOrPause(Promise.resolve(), {
    isEnabled: () => true,
    isPaused: () => false,
  });

  assert.deepEqual(result, {status: 'completed', value: undefined});
});

test('a pause ends the passive load wait before DOMContentLoaded', async () => {
  const load = Promise.withResolvers<void>();
  const result = await waitForNavigationOrPause(load.promise, {
    isEnabled: () => true,
    isPaused: () => true,
  });
  assert.deepEqual(result, {status: 'paused'});
  // A later timeout must not surface as an unhandled rejection.
  load.reject(new Error('page closed'));
});

test('navigate_page can return paused without auto-resuming', async () => {
  let resumeCalls = 0;
  let reloadCalls = 0;
  let structured: Record<string, unknown> = {};
  const lines: string[] = [];
  const navigation = Promise.withResolvers<void>();
  const mainFrame = {};
  const page = {
    reload: async (options: {waitUntil: string}) => {
      assert.equal(options.waitUntil, 'commit');
      reloadCalls++;
      return {};
    },
    waitForLoadState: () => navigation.promise,
    url: () => 'https://example.test/',
    mainFrame: () => mainFrame,
  };

  await navigatePage.handler(
    {params: {type: 'reload', timeout: undefined}},
    {
      appendResponseLine: (value: string) => lines.push(value),
      setStructuredContent: (value: Record<string, unknown>) => {
        structured = value;
      },
    } as never,
    {
      createPagesSnapshot: async () => [page],
      getPages: () => [page],
      isPageSelected: () => true,
      runManagedNavigation,
      getSelectedPage: () => page,
      getSelectedFrame: () => mainFrame,
      debuggerContext: {
        isEnabled: () => true,
        isPaused: () => true,
        resume: () => {
          resumeCalls++;
          return Promise.resolve();
        },
      },
    } as never,
  );

  assert.equal(resumeCalls, 0);
  navigation.resolve();
  assert.equal(reloadCalls, 1);

  assert.equal((structured.pages as unknown[]).length, 1);
  assert.equal(structured.navigationStatus, 'paused');
  assert.equal(structured.paused, true);
  assert.match(lines.join('\n'), /paused at a breakpoint/);
});

test('navigate_page distinguishes timeouts from browser failures', async () => {
  for (const [message, code, retryable] of [
    ['Navigation timed out after 10ms', 'TIMEOUT', false],
    ['net::ERR_NAME_NOT_RESOLVED', 'CDP_ERROR', true],
  ] as const) {
    await assert.rejects(
      navigatePage.handler(
        {params: {type: 'reload', timeout: 10}},
        {} as never,
        {
          runManagedNavigation,
          getSelectedPage: () => ({
            url: () => 'https://example.test/',
            reload: async () => {
              throw new Error(message);
            },
          }),
          debuggerContext: {isEnabled: () => false},
        } as never,
      ),
      {code, retryable},
    );
  }
});

test('navigate_page rejects empty history and removes the navigation listener', async () => {
  const events = new EventEmitter();
  await assert.rejects(
    navigatePage.handler(
      {params: {type: 'back', timeout: 10}},
      {
        appendResponseLine: () => assert.fail('Unexpected navigation success'),
      } as never,
      {
        runManagedNavigation,
        getSelectedPage: () => ({
          on: events.on.bind(events),
          off: events.off.bind(events),
          goBack: async () => null,
          url: () => 'https://example.test/',
        }),
        debuggerContext: {
          isEnabled: () => true,
          isPaused: () => false,
        },
      } as never,
    ),
    {code: 'PRECONDITION_FAILED'},
  );
  assert.equal(events.listenerCount('framenavigated'), 0);
});

test('navigate_page accepts a same-URL history event even when goBack returns null', async () => {
  const url = 'https://example.test/#new';
  const events = new EventEmitter();
  let structured: Record<string, unknown> = {};
  const mainFrame = {};
  const page = {
    on: events.on.bind(events),
    off: events.off.bind(events),
    goBack: async () => {
      events.emit('framenavigated', mainFrame);
      return null;
    },
    url: () => url,
    mainFrame: () => mainFrame,
  };
  await navigatePage.handler(
    {params: {type: 'back', timeout: 10}},
    {
      appendResponseLine: () => undefined,
      setStructuredContent: (value: Record<string, unknown>) => {
        structured = value;
      },
    } as never,
    {
      createPagesSnapshot: async () => [page],
      getPages: () => [page],
      isPageSelected: () => true,
      runManagedNavigation,
      getSelectedPage: () => page,
      getSelectedFrame: () => mainFrame,
      debuggerContext: {
        isEnabled: () => true,
        isPaused: () => false,
      },
    } as never,
  );
  assert.equal(events.listenerCount('framenavigated'), 0);
  assert.equal((structured.pages as unknown[]).length, 1);
  assert.equal(structured.navigationStatus, 'completed');
  assert.equal(structured.paused, false);
});

for (const [background, activate, expectedActivations] of [
  [false, undefined, 1],
  [true, undefined, 0],
  [true, true, 1],
  [false, false, 0],
] as const) {
  test(`select_page selects the target with background=${background}, activate=${activate}`, async () => {
    let activations = 0;
    let selected: unknown;
    const main = {};
    const page = {
      url: () => 'https://example.test/',
      mainFrame: () => main,
      bringToFront: async () => {
        activations++;
      },
    };
    await selectPage.handler(
      {params: {pageIdx: 0, activate}},
      new McpResponse(),
      {
        background,
        getPageByIdx: () => page,
        selectPage: async (target: unknown) => {
          selected = target;
        },
        createPagesSnapshot: async () => [page],
        getPages: () => [page],
        isPageSelected: (candidate: unknown) => candidate === selected,
        getSelectedPage: () => selected,
        getSelectedFrame: () => main,
      } as never,
    );
    assert.equal(selected, page);
    assert.equal(activations, expectedActivations);
  });
}

test('select_page waits for target selection before returning its snapshot', async () => {
  const selected = Promise.withResolvers<void>();
  const mainFrame = {};
  const page = {
    bringToFront: async () => undefined,
    url: () => 'https://example.test/',
    mainFrame: () => mainFrame,
  };
  let settled = false;
  const call = selectPage
    .handler(
      {params: {pageIdx: 0}},
      {
        appendResponseLine: () => undefined,
        setStructuredContent: () => undefined,
      } as never,
      {
        createPagesSnapshot: async () => [page],
        getPages: () => [page],
        isPageSelected: () => true,
        runManagedNavigation,
        getSelectedPage: () => page,
        getSelectedFrame: () => mainFrame,
        getPageByIdx: () => page,
        selectPage: () => selected.promise,
      } as never,
    )
    .finally(() => {
      settled = true;
    });

  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(settled, false);
  selected.resolve();
  await call;
  assert.equal(settled, true);
});

test('createPagesSnapshot handles an empty browser page list without throwing', async () => {
  const browserContext = {
    pages: () => [],
    on: () => browserContext,
    off: () => browserContext,
  } as unknown as BrowserContext;
  const logger = (() => undefined) as unknown as Debugger;

  const context = await McpContext.from(browserContext, logger);
  assert.deepEqual(context.getPages(), []);
  assert.throws(() => context.getSelectedPage(), /No page selected/);
  context.dispose();
});

test('new_page in background mode leaves an existing blank tab untouched', async () => {
  const main = {};
  const blank = {
    url: () => 'about:blank',
    mainFrame: () => main,
    goto: async () => assert.fail('Navigated the existing tab'),
  };
  let url = 'about:blank';
  const created = {
    url: () => url,
    mainFrame: () => main,
    goto: async (target: string) => {
      url = target;
    },
  };
  const pages: Array<typeof created> = [blank];
  const target = 'https://example.test/';
  await newPage.handler(
    {params: {url: target, timeout: undefined}},
    new McpResponse(),
    {
      background: true,
      getPages: () => pages,
      newPage: async () => {
        pages.push(created);
        return created;
      },
      selectPage: async (page: unknown) => assert.equal(page, created),
      createPagesSnapshot: async () => pages,
      isPageSelected: (candidate: unknown) => candidate === created,
      getSelectedPage: () => created,
      getSelectedFrame: () => main,
    } as never,
  );
  assert.deepEqual(
    pages.map(page => page.url()),
    ['about:blank', target],
  );
});

test('new_page shows the selected 21st tab and list_pages still defaults to the first page', async () => {
  const main = {};
  const pages = Array.from({length: 21}, (_, i) => ({
    url: () => 'https://example.test/' + i,
    mainFrame: () => main,
    goto: async () => undefined,
  }));
  const page = pages[20];
  const context = {
    getPages: () => pages,
    newPage: async () => page,
    createPagesSnapshot: async () => pages,
    getSelectedPage: () => page,
    getSelectedFrame: () => main,
    isPageSelected: (candidate: unknown) => candidate === page,
  } as never;
  const result: Record<string, unknown> = {};
  const response = {
    appendResponseLine: () => undefined,
    setStructuredContent: (v: Record<string, unknown>) =>
      Object.assign(result, v),
  } as never;
  await newPage.handler(
    {params: {url: page.url(), timeout: undefined}},
    response,
    context,
  );
  assert.deepEqual(result.pages, [
    {pageIdx: 20, url: page.url(), selected: true},
  ]);
  await listPages.handler({params: {}}, response, context);
  assert.equal((result.pages as unknown[]).length, 20);
  assert.equal((result.pagination as {pageIdx: number}).pageIdx, 0);
});

test('close_page closes explicit or selected tab and rejects closing the last tab', async () => {
  const browserContext = new EventEmitter() as unknown as BrowserContext;
  const main = {url: () => 'https://example.test/', name: () => ''};
  const pages: Array<{
    url: () => string;
    isClosed: () => boolean;
    mainFrame: () => typeof main;
    frames: () => Array<typeof main>;
    setDefaultTimeout: () => void;
    setDefaultNavigationTimeout: () => void;
    on: () => void;
    off: () => void;
    close: () => Promise<void>;
  }> = [];
  for (const url of ['https://a.test/', 'https://b.test/']) {
    let closed = false;
    const current = {
      url: () => url,
      isClosed: () => closed,
      mainFrame: () => main,
      frames: () => [main],
      setDefaultTimeout: () => undefined,
      setDefaultNavigationTimeout: () => undefined,
      on: () => undefined,
      off: () => undefined,
      close: async () => {
        closed = true;
        const idx = pages.indexOf(current);
        if (idx >= 0) pages.splice(idx, 1);
      },
    };
    pages.push(current);
  }
  (browserContext as unknown as {pages: () => unknown[]}).pages = () => pages;

  const context = await McpContext.from(
    browserContext,
    (() => undefined) as unknown as Debugger,
  );
  try {
    await assert.rejects(
      closePage.handler({params: {pageIdx: 9}}, {} as never, context),
      {code: 'INVALID_ARGUMENT'},
    );

    let structured: Record<string, unknown> = {};
    await closePage.handler(
      {params: {}},
      {
        appendResponseLine: () => undefined,
        setStructuredContent: (v: Record<string, unknown>) => {
          structured = v;
        },
      } as never,
      context,
    );
    assert.equal(structured.closedPageIdx, 0);
    assert.equal(structured.closedUrl, 'https://a.test/');
    assert.equal(context.getPages().length, 1);

    await assert.rejects(
      closePage.handler({params: {pageIdx: 0}}, {} as never, context),
      {code: 'PRECONDITION_FAILED'},
    );
  } finally {
    context.dispose();
  }
});

test('close_browser reports closed mode or idempotent none when no browser is active', async () => {
  let structured: Record<string, unknown> = {};
  const lines: string[] = [];
  const response = {
    appendResponseLine: (v: string) => lines.push(v),
    setStructuredContent: (v: Record<string, unknown>) => {
      structured = v;
    },
  } as never;

  await closeBrowser.handler({params: {}}, response, {
    closeBrowser: async () => ({closed: false, closeMode: 'none'}),
  } as never);
  assert.deepEqual(structured, {closed: false, mode: 'none'});

  await closeBrowser.handler({params: {}}, response, {
    closeBrowser: async () => ({
      closed: true,
      closeMode: 'persistent-context',
    }),
  } as never);
  assert.deepEqual(structured, {closed: true, mode: 'persistent-context'});
});
