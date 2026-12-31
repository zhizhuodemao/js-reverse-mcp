/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {appendPagesSnapshot} from '../domains/pages/renderPagesSnapshot.js';
import {assertBrowserUrlAllowed} from '../LocalFileAccess.js';
import {zod} from '../third_party/index.js';
import {normalizeToolError, ToolError} from '../ToolError.js';
import {
  type PauseAwareResult,
  type PauseStateReader,
  waitForActionOrPause,
} from '../utils/pauseAware.js';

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

export type NavigationWaitResult<T = unknown> = PauseAwareResult<T>;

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
): Promise<NavigationWaitResult<T>> {
  return await waitForActionOrPause(navigation, debugger_);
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
  frameSelectionInvalidated: zod.literal(true).optional(),
};

const PAGES_SNAPSHOT_OUTPUT_SCHEMA = createToolOutputSchema(
  PAGES_SNAPSHOT_DATA_SHAPE,
);

const NAVIGATE_PAGE_OUTPUT_SCHEMA = createToolOutputSchema({
  ...PAGES_SNAPSHOT_DATA_SHAPE,
  navigationStatus: zod.enum(['completed', 'paused']),
  paused: zod.boolean(),
});

const CLOSE_PAGE_OUTPUT_SCHEMA = createToolOutputSchema({
  ...PAGES_SNAPSHOT_DATA_SHAPE,
  closedPageIdx: zod.number().int(),
  closedUrl: zod.string(),
});

const CLOSE_BROWSER_OUTPUT_SCHEMA = createToolOutputSchema({
  closed: zod.boolean(),
  mode: zod.enum(['persistent-context', 'launched', 'connected-cdp', 'none']),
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
    activate: zod
      .boolean()
      .optional()
      .describe(
        'Bring the tab and its window to the foreground. Defaults to false with --background, true otherwise. In background mode, request true only for an explicit user handoff.',
      ),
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
    if (request.params.activate ?? !context.background) {
      await page.bringToFront();
    }
    await context.selectPage(page);
    await appendPagesSnapshot(response, context);
  },
});

export const newPage = defineTool({
  name: 'new_page',
  description:
    'Opens a URL and selects it for MCP. Reuses a blank tab if present, except in --background mode where only the MCP startup tab can be reused. Waits for DOMContentLoaded only; preserves cookies, storage, and cache.',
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
    // In background mode only BackgroundPages knows which blank tab we own.
    const existingBlank = context.background
      ? undefined
      : context.getPages().find(p => p.url() === 'about:blank');
    const page = existingBlank ?? (await context.newPage(request.signal));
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
    'Navigates, reloads, or moves history in the selected page. Waits for DOMContentLoaded only and returns early if execution pauses at a breakpoint. Does not clear cookies, storage, or cache. A new document invalidates previous scriptIds. URL and XHR breakpoints are restored when possible.',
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
    // Finish the navigation command at commit. Only the passive load-state
    // wait may be left pending when a script pauses during document loading.
    const waitUntil = debugger_.isEnabled() ? 'commit' : 'domcontentloaded';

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
                waitUntil,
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
            execute: () => page.goBack({...options, waitUntil}),
            onCompleteLine: () => `Navigated back to ${page.url()}.`,
            pausedLine:
              'Navigation back started; execution is paused at a breakpoint.',
            emptyHistoryError:
              'The page has no previous history entry to navigate to.',
          };
        case 'forward':
          return {
            execute: () => page.goForward({...options, waitUntil}),
            onCompleteLine: () => `Navigated forward to ${page.url()}.`,
            pausedLine:
              'Navigation forward started; execution is paused at a breakpoint.',
            emptyHistoryError:
              'The page has no next history entry to navigate to.',
          };
        case 'reload':
          return {
            execute: () => page.reload({...options, waitUntil}),
            onCompleteLine: () => 'Reloaded the page.',
            pausedLine:
              'Page reload started; execution is paused at a breakpoint.',
          };
      }
    })();

    const runNav = async (): Promise<NavigationWaitResult<unknown>> => {
      const start = Date.now();
      // A history entry may have exactly the same URL and different state.
      let historyMoved = false;
      const onFrame = (frame: ReturnType<typeof page.mainFrame>) => {
        if (frame === page.mainFrame()) historyMoved = true;
      };
      if (navSpec.emptyHistoryError) page.on('framenavigated', onFrame);
      try {
        const value = await navSpec.execute();
        if (
          value === null &&
          navSpec.emptyHistoryError &&
          !historyMoved &&
          page.url() === urlBeforeNavigation
        ) {
          throw new ToolError('PRECONDITION_FAILED', navSpec.emptyHistoryError);
        }
        if (waitUntil === 'commit' && value !== null) {
          const remaining = Math.max(1, options.timeout - (Date.now() - start));
          return await waitForNavigationOrPause(
            page
              .waitForLoadState('domcontentloaded', {timeout: remaining})
              .then(() => value),
            debugger_,
          );
        }
        return {status: 'completed', value};
      } catch (error) {
        return {status: 'error', error};
      } finally {
        if (navSpec.emptyHistoryError) page.off('framenavigated', onFrame);
      }
    };

    request.signal?.throwIfAborted();
    const result = await context.runManagedNavigation(runNav);
    const navigationCompleted = result.status === 'completed';
    if (result.status === 'completed') {
      response.appendResponseLine(navSpec.onCompleteLine());
      if (result.value !== null) {
        response.appendResponseLine(
          'Previously obtained script IDs are now invalid.',
        );
      }
    } else if (result.status === 'paused') {
      response.appendResponseLine(navSpec.pausedLine);
    } else {
      throwNavigationFailure(result.error);
    }

    assertBrowserUrlAllowed(page.url());

    if (navigationCompleted && result.value !== null && debugger_.isEnabled()) {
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
    response.setSummary?.(
      navigationCompleted ? navSpec.onCompleteLine() : navSpec.pausedLine,
    );
  },
});

export const closePage = defineTool({
  name: 'close_page',
  description:
    'Closes an open browser tab by snapshot index from list_pages (or the currently selected page when pageIdx is omitted) and updates selection to a remaining open page. Indices shift after closing. Fails with PRECONDITION_FAILED if only one page remains open (use close_browser to shut down the browser session).',
  annotations: {
    title: 'Close Page',
    category: ToolCategory.NAVIGATION,
    readOnlyHint: false,
    destructiveHint: true,
  },
  outputSchema: CLOSE_PAGE_OUTPUT_SCHEMA,
  schema: {
    pageIdx: zod
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'Zero-based page index from list_pages to close. Omit to close the currently selected page.',
      ),
  },
  handler: async (request, response, context) => {
    const pages = context.getPages();
    let targetIdx = request.params.pageIdx;
    if (targetIdx === undefined) {
      const selected = context.getSelectedPage();
      const idx = pages.indexOf(selected);
      if (idx === -1) {
        throw new ToolError(
          'PRECONDITION_FAILED',
          'No selected page is available to close.',
        );
      }
      targetIdx = idx;
    }

    const targetPage = context.getPageByIdx(targetIdx);
    const closedUrl = targetPage.url();
    await context.closePage(targetIdx);

    const summary = `Closed page ${targetIdx} (${closedUrl}).`;
    response.appendResponseLine(summary);
    await appendPagesSnapshot(response, context, undefined, {
      closedPageIdx: targetIdx,
      closedUrl,
    });
    response.setSummary?.(summary);
  },
});

export const closeBrowser = defineTool({
  name: 'close_browser',
  description:
    'Closes the active MCP browser session (shutting down the launched Chrome instance and releasing its persistent profile lock, or disconnecting the CDP transport when attached via --browserUrl) and resets in-memory session state without lazily launching a browser when none is open. Subsequent browser tools automatically start or reconnect a fresh session.',
  annotations: {
    title: 'Close Browser',
    category: ToolCategory.NAVIGATION,
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
  },
  requiresBrowser: false,
  outputSchema: CLOSE_BROWSER_OUTPUT_SCHEMA,
  schema: {},
  handler: async (_request, response, context) => {
    const result = context.closeBrowser
      ? await context.closeBrowser()
      : {closed: false, closeMode: 'none' as const};

    if (!result.closed) {
      const summary = 'No active browser session was open.';
      response.appendResponseLine(summary);
      response.setStructuredContent({
        closed: false,
        mode: 'none',
      });
      response.setSummary?.(summary);
      return;
    }

    const summary =
      result.closeMode === 'connected-cdp'
        ? 'Disconnected from external CDP browser session.'
        : 'Closed active browser session and released profile lock.';
    response.appendResponseLine(summary);
    response.setStructuredContent({
      closed: true,
      mode: result.closeMode,
    });
    response.setSummary?.(summary);
  },
});
