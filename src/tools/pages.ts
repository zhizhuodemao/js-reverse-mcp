/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {appendPagesSnapshot} from '../domains/pages/renderPagesSnapshot.js';
import {assertBrowserUrlAllowed} from '../LocalFileAccess.js';
import {zod} from '../third_party/index.js';
import {normalizeToolError, ToolError} from '../ToolError.js';

import {ToolCategory} from './categories.js';
import {
  createToolOutputSchema,
  defineTool,
  PAGINATION_OUTPUT_SCHEMA,
  paginationSchema,
  timeoutSchema,
} from './ToolDefinition.js';

// Default navigation timeout in milliseconds (10 seconds)
const DEFAULT_NAV_TIMEOUT = 10000;
const PAUSE_POLL_INTERVAL_MS = 50;

export type NavigationWaitResult<T = unknown> =
  | {status: 'completed'; value: T}
  | {status: 'paused'}
  | {status: 'error'; error: unknown};

interface PauseStateReader {
  isEnabled(): boolean;
  isPaused(): boolean;
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function throwNavigationFailure(error: unknown): never {
  const normalized = normalizeToolError(error, {readOnly: false});
  if (normalized.code !== 'INTERNAL') {
    throw normalized;
  }
  throw new ToolError('CDP_ERROR', `Navigation failed: ${normalized.message}`, {
    cause: error,
    retryable: true,
  });
}

export async function waitForNavigationOrPause<T>(
  navigation: Promise<T>,
  debugger_: PauseStateReader,
  stopNavigation: () => Promise<void>,
): Promise<NavigationWaitResult<T>> {
  const navigationResult = navigation.then(
    value => ({status: 'completed', value}) as const,
    error => ({status: 'error', error}) as const,
  );

  if (!debugger_.isEnabled()) {
    return navigationResult;
  }

  let stopped = false;
  const pauseResult = (async (): Promise<NavigationWaitResult<T>> => {
    while (!stopped) {
      if (debugger_.isPaused()) {
        return {status: 'paused'};
      }
      await delay(PAUSE_POLL_INTERVAL_MS);
    }
    // The loop only stops after another raced branch has resolved. This value
    // is never selected, but keeps the polling task finite.
    return {status: 'completed', value: undefined as T};
  })();

  const result = await Promise.race([navigationResult, pauseResult]);
  stopped = true;
  if (result.status === 'paused') {
    await stopNavigation().catch(() => undefined);
    // Page.stopLoading normally settles the Playwright navigation immediately.
    // Even if it fails, goto/reload carries its own bounded timeout. Drain it so
    // the tool mutex is never released while the navigation is still running.
    await navigationResult;
  }
  return result;
}

async function rebuildScriptsAfterNavigationFailure(
  context: {reinitDebugger(): Promise<void>},
  debugger_: PauseStateReader,
): Promise<void> {
  if (debugger_.isEnabled()) {
    await context.reinitDebugger();
  }
}

const PAGES_SNAPSHOT_DATA_SHAPE = {
  pages: zod.array(
    zod.object({
      pageIdx: zod.number().int(),
      url: zod.string(),
      selected: zod.boolean(),
    }),
  ),
  pagination: PAGINATION_OUTPUT_SCHEMA,
  selectedFrame: zod
    .object({
      url: zod.string(),
      name: zod.string(),
    })
    .optional(),
};

const PAGES_SNAPSHOT_OUTPUT_SCHEMA = createToolOutputSchema(
  PAGES_SNAPSHOT_DATA_SHAPE,
);

const NAVIGATE_PAGE_OUTPUT_SCHEMA = createToolOutputSchema({
  ...PAGES_SNAPSHOT_DATA_SHAPE,
  navigationStatus: zod.enum(['completed', 'paused']),
  paused: zod.boolean(),
});

export const listPages = defineTool({
  name: 'list_pages',
  description:
    'Lists open browser pages with snapshot indices and selection state. Read-only; indices may shift when pages open or close.',
  annotations: {
    title: 'List Pages',
    category: ToolCategory.NAVIGATION,
    readOnlyHint: true,
  },
  outputSchema: PAGES_SNAPSHOT_OUTPUT_SCHEMA,
  schema: paginationSchema,
  handler: async (request, response, context) => {
    await appendPagesSnapshot(response, context, {
      pageSize: request.params.pageSize,
      pageIdx: request.params.pageIdx,
    });
  },
});

export const selectPage = defineTool({
  name: 'select_page',
  description:
    'Selects an open browser page by snapshot index from list_pages as the active target for subsequent tools. Does not navigate or open tabs.',
  annotations: {
    title: 'Select Page',
    category: ToolCategory.NAVIGATION,
    readOnlyHint: false,
  },
  outputSchema: PAGES_SNAPSHOT_OUTPUT_SCHEMA,
  schema: {
    pageIdx: zod
      .number()
      .int()
      .min(0)
      .describe(
        'Zero-based page index from list_pages. Indices may shift when pages open or close.',
      ),
  },
  handler: async (request, response, context) => {
    const page = context.getPageByIdx(request.params.pageIdx);
    assertBrowserUrlAllowed(page.url());
    await page.bringToFront();
    await context.selectPage(page);
    await appendPagesSnapshot(response, context, {
      pageIdx: Math.floor(request.params.pageIdx / 20),
    });
  },
});

export const newPage = defineTool({
  name: 'new_page',
  description:
    'Opens a URL in a new browser page (reusing an existing about:blank tab if present) and selects it. Waits for DOMContentLoaded only; preserves cookies, storage, and cache.',
  annotations: {
    title: 'New Page',
    category: ToolCategory.NAVIGATION,
    readOnlyHint: false,
  },
  outputSchema: PAGES_SNAPSHOT_OUTPUT_SCHEMA,
  schema: {
    url: zod.string().describe('Absolute URL to load.'),
    referer: zod
      .string()
      .optional()
      .describe(
        'Optional Referer header value sent with the navigation request. Omit to send no spoofed Referer.',
      ),
    ...timeoutSchema,
  },
  handler: async (request, response, context) => {
    assertBrowserUrlAllowed(request.params.url);
    // launchPersistentContext opens an initial about:blank tab on startup.
    // If a blank tab is still around (either the startup one or an explicitly
    // requested one), navigate it in place instead of opening another tab —
    // avoids the "two about:blank" UX on first MCP tool call.
    const existingBlank = context
      .getPages()
      .find(p => p.url() === 'about:blank');
    const page = existingBlank ?? (await context.newPage());
    if (existingBlank) {
      await context.selectPage(existingBlank);
    }

    // Use plain goto without waitForEventsAfterAction to avoid creating
    // a CDP session during navigation. Anti-bot systems detect the extra
    // CDP session that WaitForHelper creates (Page.frameStartedNavigating listener).
    await page.goto(request.params.url, {
      timeout: request.params.timeout ?? DEFAULT_NAV_TIMEOUT,
      waitUntil: 'domcontentloaded',
      ...(request.params.referer ? {referer: request.params.referer} : {}),
    });
    assertBrowserUrlAllowed(page.url());

    await appendPagesSnapshot(response, context);
  },
});

export const navigatePage = defineTool({
  name: 'navigate_page',
  description:
    'Navigates, reloads, or moves history in the selected page. Waits for DOMContentLoaded only and returns early if execution pauses at a breakpoint. Does not clear cookies, storage, or cache. Invalidates previous scriptIds; URL and XHR breakpoints are restored when possible.',
  annotations: {
    title: 'Navigate Page',
    category: ToolCategory.NAVIGATION,
    readOnlyHint: false,
  },
  outputSchema: NAVIGATE_PAGE_OUTPUT_SCHEMA,
  schema: {
    type: zod
      .enum(['url', 'back', 'forward', 'reload'])
      .optional()
      .describe(
        'Navigation action: url, back, forward, or reload. Defaults to "url" when url is provided.',
      ),
    url: zod
      .string()
      .optional()
      .describe(
        'Target URL. Required for type="url"; invalid for back, forward, or reload.',
      ),
    referer: zod
      .string()
      .optional()
      .describe(
        'Optional Referer header value for type="url". Invalid for back, forward, or reload.',
      ),
    ...timeoutSchema,
  },
  handler: async (request, response, context) => {
    const page = context.getSelectedPage();
    const options = {
      timeout: request.params.timeout ?? DEFAULT_NAV_TIMEOUT,
    };

    if (!request.params.type && !request.params.url) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'Either URL or a type is required.',
      );
    }

    if (!request.params.type) {
      request.params.type = 'url';
    }
    if (request.params.type === 'url') {
      if (!request.params.url) {
        throw new ToolError(
          'INVALID_ARGUMENT',
          'A URL is required for navigation of type=url.',
        );
      }
      assertBrowserUrlAllowed(request.params.url);
    } else {
      if (request.params.url !== undefined) {
        throw new ToolError(
          'INVALID_ARGUMENT',
          `url is only valid when type="url" (received type="${request.params.type}").`,
        );
      }
      if (request.params.referer !== undefined) {
        throw new ToolError(
          'INVALID_ARGUMENT',
          `referer is only valid when type="url" (received type="${request.params.type}").`,
        );
      }
    }

    const debugger_ = context.debuggerContext;
    const urlBeforeNavigation = page.url();

    // Use plain navigation without waitForEventsAfterAction to avoid creating
    // a CDP session during navigation. Anti-bot systems detect the extra
    // CDP session that WaitForHelper creates (Page.frameStartedNavigating listener).
    interface NavigationSpec {
      execute: () => Promise<unknown>;
      onCompleteLine: () => string;
      pausedLine: string;
      emptyHistoryError?: string;
    }

    const navSpec: NavigationSpec = (() => {
      switch (request.params.type) {
        case 'url': {
          const targetUrl = request.params.url!;
          return {
            execute: () =>
              page.goto(targetUrl, {
                ...options,
                waitUntil: 'domcontentloaded',
                ...(request.params.referer
                  ? {referer: request.params.referer}
                  : {}),
              }),
            onCompleteLine: () => `Navigated to ${targetUrl}.`,
            pausedLine: `Navigation to ${targetUrl} started; execution is paused at a breakpoint.`,
          };
        }
        case 'back':
          return {
            execute: () =>
              page.goBack({...options, waitUntil: 'domcontentloaded'}),
            onCompleteLine: () => `Navigated back to ${page.url()}.`,
            pausedLine:
              'Navigation back started; execution is paused at a breakpoint.',
            emptyHistoryError:
              'The page has no previous history entry to navigate to.',
          };
        case 'forward':
          return {
            execute: () =>
              page.goForward({...options, waitUntil: 'domcontentloaded'}),
            onCompleteLine: () => `Navigated forward to ${page.url()}.`,
            pausedLine:
              'Navigation forward started; execution is paused at a breakpoint.',
            emptyHistoryError:
              'The page has no next history entry to navigate to.',
          };
        case 'reload':
          return {
            execute: () =>
              page.reload({...options, waitUntil: 'domcontentloaded'}),
            onCompleteLine: () => 'Reloaded the page.',
            pausedLine:
              'Page reload started; execution is paused at a breakpoint.',
          };
      }
    })();

    const runNav = async () =>
      waitForNavigationOrPause(navSpec.execute(), debugger_, () =>
        context.stopPageLoading(page),
      );

    request.signal?.throwIfAborted();
    let navigationCompleted = false;
    const result =
      typeof context.runManagedNavigation === 'function'
        ? await context.runManagedNavigation(runNav)
        : await (async () => {
            if (typeof context.prepareForNavigation === 'function') {
              await context.prepareForNavigation();
            } else if (debugger_.isEnabled()) {
              debugger_.clearScripts();
            }
            return runNav();
          })();
    if (result.status === 'completed') {
      if (result.value === null) {
        // Same-document or non-HTTP navigations can return null without
        // replaying scriptParsed for existing scripts.
        await rebuildScriptsAfterNavigationFailure(context, debugger_);
        if (navSpec.emptyHistoryError && page.url() === urlBeforeNavigation) {
          throw new ToolError('PRECONDITION_FAILED', navSpec.emptyHistoryError);
        }
      }
      navigationCompleted = true;
      response.appendResponseLine(navSpec.onCompleteLine());
      response.appendResponseLine(
        'Previously obtained script IDs are now invalid.',
      );
    } else if (result.status === 'paused' || debugger_.isPaused()) {
      response.appendResponseLine(navSpec.pausedLine);
    } else {
      const normalizedErr = normalizeToolError(result.error, {
        readOnly: false,
      });
      // Do not block waiting on Debugger.disable/enable while a timed-out
      // navigation is still in flight in the browser renderer; TargetState
      // resyncs scripts once the document settles.
      if (normalizedErr.code !== 'TIMEOUT') {
        await rebuildScriptsAfterNavigationFailure(context, debugger_);
      }
      throwNavigationFailure(result.error);
    }

    assertBrowserUrlAllowed(page.url());

    // Restore XHR/event breakpoints and exception pause state after navigation
    // — Chrome resets DOMDebugger state on page navigation.
    if (navigationCompleted && debugger_.isEnabled()) {
      await debugger_.restoreXHRBreakpoints();
      await debugger_.restoreEventListenerBreakpoints();
      await debugger_.restorePauseOnExceptions();
    }

    await appendPagesSnapshot(response, context, undefined, {
      navigationStatus: navigationCompleted
        ? ('completed' as const)
        : ('paused' as const),
      paused: !navigationCompleted,
    });
  },
});
