/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {test} from 'node:test';

import {McpContext} from '../../src/McpContext.js';
import type {BrowserContext, Debugger} from '../../src/third_party/index.js';
import {normalizeToolError} from '../../src/ToolError.js';
import {
  listPages,
  navigatePage,
  newPage,
  selectPage,
  waitForNavigationOrPause,
} from '../../src/tools/pages.js';

const runManagedNavigation = <T>(action: () => Promise<T>) => action();

function createDebuggerState() {
  let enabled = true;
  let paused = false;
  return {
    debugger_: {
      isEnabled: () => enabled,
      isPaused: () => paused,
    },
    setEnabled: (value: boolean) => {
      enabled = value;
    },
    setPaused: (value: boolean) => {
      paused = value;
    },
  };
}

test('waits for navigation when debugger does not pause', async () => {
  const state = createDebuggerState();

  const result = await waitForNavigationOrPause(
    Promise.resolve(),
    state.debugger_,
  );

  assert.deepEqual(result, {status: 'completed', value: undefined});
});

test('a pause ends the passive load wait before DOMContentLoaded', async () => {
  const state = createDebuggerState();
  const load = Promise.withResolvers<void>();
  state.setPaused(true);
  const result = await waitForNavigationOrPause(load.promise, state.debugger_);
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

test('navigate_page propagates navigation failures into the error envelope', async () => {
  const navigationError = new Error('Navigation timed out after 10ms');
  await assert.rejects(
    navigatePage.handler(
      {params: {type: 'reload', timeout: 10}},
      {appendResponseLine: () => undefined} as never,
      {
        runManagedNavigation,
        getSelectedPage: () => ({
          reload: async () => {
            throw navigationError;
          },
          url: () => 'https://example.test/',
        }),
        debuggerContext: {
          isEnabled: () => false,
          isPaused: () => false,
        },
      } as never,
    ),
    error => {
      const normalized = normalizeToolError(error, {readOnly: false});
      return normalized.code === 'TIMEOUT' && normalized.retryable === false;
    },
  );
});

test('navigate_page gives browser failures a stable CDP error code', async () => {
  await assert.rejects(
    navigatePage.handler(
      {params: {type: 'reload', timeout: 10}},
      {appendResponseLine: () => undefined} as never,
      {
        runManagedNavigation,
        getSelectedPage: () => ({
          reload: async () => {
            throw new Error('net::ERR_NAME_NOT_RESOLVED');
          },
          url: () => 'https://invalid.test/',
        }),
        debuggerContext: {
          isEnabled: () => false,
          isPaused: () => false,
        },
      } as never,
    ),
    error => {
      const normalized = normalizeToolError(error);
      return normalized.code === 'CDP_ERROR' && normalized.retryable;
    },
  );
});

test('navigate_page rejects a back-navigation no-op without resetting the debugger', async () => {
  let reinitCalls = 0;
  const lines: string[] = [];

  await assert.rejects(
    navigatePage.handler(
      {params: {type: 'back', timeout: 10}},
      {appendResponseLine: (line: string) => lines.push(line)} as never,
      {
        runManagedNavigation,
        getSelectedPage: () => ({
          on: () => undefined,
          off: () => undefined,
          goBack: async () => null,
          url: () => 'https://example.test/',
        }),
        debuggerContext: {
          isEnabled: () => true,
          isPaused: () => false,
        },
        reinitDebugger: async () => {
          reinitCalls++;
        },
      } as never,
    ),
    error => {
      const normalized = normalizeToolError(error);
      return normalized.code === 'PRECONDITION_FAILED';
    },
  );

  assert.equal(reinitCalls, 0);
  assert.doesNotMatch(lines.join('\n'), /Successfully navigated back/);
});

test('navigate_page accepts a same-URL history traversal without resetting the debugger', async () => {
  const url = 'https://example.test/#new';
  const events = new EventEmitter();
  let reinitCalls = 0;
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
        clearScripts: () => undefined,
        restoreXHRBreakpoints: async () => undefined,
        restoreEventListenerBreakpoints: async () => undefined,
        restorePauseOnExceptions: async () => undefined,
      },
      reinitDebugger: async () => {
        reinitCalls++;
      },
    } as never,
  );
  assert.equal(reinitCalls, 0);
  assert.equal(events.listenerCount('framenavigated'), 0);
  assert.equal((structured.pages as unknown[]).length, 1);
  assert.equal(structured.navigationStatus, 'completed');
  assert.equal(structured.paused, false);
});

test('navigate_page preserves the script cache after a failed navigation', async () => {
  let reinitCalls = 0;
  await assert.rejects(
    navigatePage.handler(
      {params: {type: 'reload', timeout: 10}},
      {appendResponseLine: () => undefined} as never,
      {
        runManagedNavigation,
        getSelectedPage: () => ({
          reload: async () => {
            throw new Error('net::ERR_FAILED');
          },
          url: () => 'https://example.test/',
        }),
        debuggerContext: {
          isEnabled: () => true,
          isPaused: () => false,
          clearScripts: () => undefined,
        },
        reinitDebugger: async () => {
          reinitCalls++;
        },
      } as never,
    ),
  );
  assert.equal(reinitCalls, 0);
});

test('select_page waits for debugger reinitialization before returning', async () => {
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
