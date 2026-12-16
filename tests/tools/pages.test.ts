/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {McpContext} from '../../src/McpContext.js';
import type {BrowserContext, Debugger} from '../../src/third_party/index.js';
import {normalizeToolError} from '../../src/ToolError.js';
import {
  navigatePage,
  selectPage,
  waitForNavigationOrPause,
} from '../../src/tools/pages.js';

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
    async () => undefined,
  );

  assert.deepEqual(result, {status: 'completed', value: undefined});
});

test('returns paused only after the stopped navigation settles', async () => {
  const state = createDebuggerState();
  const navigation = Promise.withResolvers<void>();
  let stopCalls = 0;
  let settled = false;

  setTimeout(() => {
    state.setPaused(true);
  }, 0);

  const resultPromise = waitForNavigationOrPause(
    navigation.promise,
    state.debugger_,
    async () => {
      stopCalls++;
    },
  );
  void resultPromise.then(() => {
    settled = true;
  });

  await new Promise(resolve => setTimeout(resolve, 75));
  assert.equal(stopCalls, 1);
  assert.equal(settled, false);
  navigation.reject(new Error('navigation stopped'));
  const result = await resultPromise;

  assert.deepEqual(result, {status: 'paused'});
});

test('navigate_page can return paused without auto-resuming', async () => {
  let resumeCalls = 0;
  let reloadCalls = 0;
  let clearScriptsCalls = 0;
  let structured: Record<string, unknown> = {};
  const lines: string[] = [];
  const navigation = Promise.withResolvers<void>();
  const mainFrame = {};
  const page = {
    reload: () => {
      reloadCalls++;
      return navigation.promise;
    },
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
      getSelectedPage: () => page,
      getSelectedFrame: () => mainFrame,
      debuggerContext: {
        isEnabled: () => true,
        isPaused: () => true,
        clearScripts: () => {
          clearScriptsCalls++;
        },
        resume: () => {
          resumeCalls++;
          return Promise.resolve();
        },
      },
      stopPageLoading: async () => {
        navigation.reject(new Error('navigation stopped'));
      },
    } as never,
  );

  assert.equal(resumeCalls, 0);
  assert.equal(reloadCalls, 1);
  assert.equal(clearScriptsCalls, 1);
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

test('navigate_page rebuilds scripts and rejects a back-navigation no-op', async () => {
  let clearScriptsCalls = 0;
  let reinitCalls = 0;
  const lines: string[] = [];

  await assert.rejects(
    navigatePage.handler(
      {params: {type: 'back', timeout: 10}},
      {appendResponseLine: (line: string) => lines.push(line)} as never,
      {
        getSelectedPage: () => ({
          goBack: async () => null,
          url: () => 'https://example.test/',
        }),
        debuggerContext: {
          isEnabled: () => true,
          isPaused: () => false,
          clearScripts: () => {
            clearScriptsCalls++;
          },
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

  assert.equal(clearScriptsCalls, 1);
  assert.equal(reinitCalls, 1);
  assert.doesNotMatch(lines.join('\n'), /Successfully navigated back/);
});

test('navigate_page accepts a null same-document history response', async () => {
  let url = 'https://example.test/#new';
  let reinitCalls = 0;
  let structured: Record<string, unknown> = {};
  const mainFrame = {};
  const page = {
    goBack: async () => {
      url = 'https://example.test/#old';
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
  assert.equal(reinitCalls, 1);
  assert.equal((structured.pages as unknown[]).length, 1);
  assert.equal(structured.navigationStatus, 'completed');
  assert.equal(structured.paused, false);
});

test('navigate_page rebuilds the script cache after a failed navigation', async () => {
  let reinitCalls = 0;
  await assert.rejects(
    navigatePage.handler(
      {params: {type: 'reload', timeout: 10}},
      {appendResponseLine: () => undefined} as never,
      {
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
  assert.equal(reinitCalls, 1);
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
