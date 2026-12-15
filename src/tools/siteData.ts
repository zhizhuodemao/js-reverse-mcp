/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {zod} from '../third_party/index.js';
import {ToolError} from '../ToolError.js';
import {
  paginateOrThrow,
  renderPaginationInfoLines,
} from '../utils/pagination.js';

import {ToolCategory} from './categories.js';
import {
  createToolOutputSchema,
  defineTool,
  PAGINATION_OUTPUT_SCHEMA,
  paginationSchema,
} from './ToolDefinition.js';

function getHttpUrl(value: string): URL | undefined {
  try {
    const url = new URL(value);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return url;
    }
  } catch {
    return;
  }
  return;
}

function formatValues(values: string[]): string {
  const uniqueValues = [...new Set(values)].sort();
  if (uniqueValues.length === 0) {
    return 'none';
  }

  return uniqueValues.join(', ');
}

function formatCookieScope(cookie: {
  name: string;
  domain: string;
  path: string;
}): string {
  return `${cookie.name} @ ${cookie.domain}${cookie.path}`;
}

export const listCookies = defineTool({
  name: 'list_cookies',
  description:
    'Lists effective browser cookies matching the selected page and its HTTP(S) frames, including HttpOnly, Secure, SameSite, expiry, and partitioned cookies not visible via document.cookie. Read-only. Requires an http(s) selected page.',
  annotations: {
    title: 'List Cookies',
    category: ToolCategory.BROWSER_STATE,
    readOnlyHint: true,
  },
  outputSchema: createToolOutputSchema({
    url: zod.string(),
    cookies: zod.array(
      zod.object({
        name: zod.string(),
        value: zod.string(),
        domain: zod.string(),
        path: zod.string(),
        expires: zod.number(),
        httpOnly: zod.boolean(),
        secure: zod.boolean(),
        sameSite: zod.string(),
        partitionKey: zod.string().nullable(),
      }),
    ),
    pagination: PAGINATION_OUTPUT_SCHEMA,
  }),
  schema: {
    name: zod
      .string()
      .trim()
      .min(1)
      .optional()
      .describe('Optional exact cookie name filter.'),
    domain: zod
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        'Optional case-insensitive substring matched against cookie domain.',
      ),
    ...paginationSchema,
  },
  handler: async (request, response, context) => {
    const page = context.getSelectedPage();
    const pageUrl = page.url();
    const parsedUrl = getHttpUrl(pageUrl);
    if (!parsedUrl) {
      throw new ToolError(
        'PRECONDITION_FAILED',
        `list_cookies requires an http(s) selected page. Current URL is ${pageUrl}.`,
      );
    }

    const frameUrls = [
      ...new Set(
        page
          .frames()
          .map(frame => getHttpUrl(frame.url())?.href)
          .filter((href): href is string => Boolean(href)),
      ),
    ];
    if (frameUrls.length === 0) {
      frameUrls.push(parsedUrl.href);
    }

    const rawCookies = await page.context().cookies(frameUrls);
    const deduped = new Map<string, (typeof rawCookies)[number]>();
    for (const cookie of rawCookies) {
      const key = `${cookie.name}\u0000${cookie.domain}\u0000${cookie.path}\u0000${cookie.partitionKey ?? ''}`;
      if (!deduped.has(key)) {
        deduped.set(key, cookie);
      }
    }

    let cookies = Array.from(deduped.values()).sort(
      (a, b) =>
        a.name.localeCompare(b.name) ||
        a.domain.localeCompare(b.domain) ||
        a.path.localeCompare(b.path),
    );

    if (request.params.name) {
      cookies = cookies.filter(cookie => cookie.name === request.params.name);
    }
    if (request.params.domain) {
      const lowerDomain = request.params.domain.toLowerCase();
      cookies = cookies.filter(cookie =>
        cookie.domain.toLowerCase().includes(lowerDomain),
      );
    }

    const paginated = paginateOrThrow(cookies, {
      pageSize: request.params.pageSize,
      pageIdx: request.params.pageIdx,
    });

    response.appendResponseLine(`## Cookies for ${parsedUrl.origin}`);
    if (cookies.length === 0) {
      response.appendResponseLine('No matching cookies found.');
    } else {
      for (const line of renderPaginationInfoLines(paginated)) {
        response.appendResponseLine(line);
      }
      for (const cookie of paginated.items) {
        const flags = [
          cookie.httpOnly ? 'HttpOnly' : null,
          cookie.secure ? 'Secure' : null,
          cookie.sameSite ? `SameSite=${cookie.sameSite}` : null,
          cookie.partitionKey ? `PartitionKey=${cookie.partitionKey}` : null,
        ].filter(Boolean);
        const flagSuffix = flags.length > 0 ? ` [${flags.join('; ')}]` : '';
        response.appendResponseLine(
          `- ${cookie.name}=${cookie.value} (${cookie.domain}${cookie.path})${flagSuffix}`,
        );
      }
    }

    response.setStructuredContent({
      url: pageUrl,
      cookies: paginated.items.map(cookie => ({
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path,
        expires: cookie.expires,
        httpOnly: cookie.httpOnly,
        secure: cookie.secure,
        sameSite: cookie.sameSite,
        partitionKey: cookie.partitionKey ?? null,
      })),
      pagination: paginated.meta,
    });
  },
});

export const clearSiteData = defineTool({
  name: 'clear_site_data',
  description: `Irreversibly clear browser state after confirm=true to create a clean replay environment for the selected page. Use this before replaying login, session creation, storage initialization, or other state-dependent flows; do not use it to inspect cookies or determine which response set one. For cookie provenance, including HttpOnly, Secure, and SameSite attributes, use list_network_requests with cookieName first. Cleanup covers cookies affecting the selected page's HTTP(S) frames—including HttpOnly and Secure cookies through the browser context—persistent storage for those frame origins, and each HTTP(S) frame's sessionStorage. It does not reload the page. The browser HTTP cache is global and is preserved by default; set clearBrowserCache=true only when that wider cross-page effect is explicitly intended.`,
  annotations: {
    title: 'Clear Site Data',
    category: ToolCategory.BROWSER_STATE,
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
  },
  outputSchema: createToolOutputSchema({
    origin: zod.string(),
    url: zod.string(),
    cookieScopesCleared: zod.number().int(),
    cookieScopesFailed: zod.number().int(),
    browserCacheCleared: zod.boolean(),
    storageOriginsCleared: zod.array(zod.string()),
    storageOriginsFailed: zod.array(zod.string()),
    sessionStorageFramesCleared: zod.array(zod.string()),
    sessionStorageFramesFailed: zod.array(zod.string()),
    warnings: zod.array(zod.string()),
  }),
  schema: {
    clearBrowserCache: zod
      .boolean()
      .optional()
      .default(false)
      .describe(
        'Also clear the browser-wide HTTP cache. Leave false for site-scoped replay cleanup. Setting true has a wider global effect on every page and origin in this browser, not only the selected page or its frame origins.',
      ),
  },
  handler: async (request, response, context) => {
    const debugger_ = context.debuggerContext;
    if (debugger_.isEnabled() && debugger_.isPaused()) {
      throw new ToolError(
        'PRECONDITION_FAILED',
        'Execution is paused at a breakpoint. clear_site_data needs page JavaScript to clear sessionStorage, which cannot complete while execution is paused. Resume with pause_or_resume(action="resume"), then retry clear_site_data.',
      );
    }

    const page = context.getSelectedPage();
    const pageUrl = page.url();
    const url = new URL(pageUrl);

    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new ToolError(
        'PRECONDITION_FAILED',
        `clear_site_data requires an http(s) selected page. Current URL is ${pageUrl}. Navigate to the target site first.`,
      );
    }

    const browserContext = page.context();
    const frameUrls = [
      ...new Map(
        page
          .frames()
          .map(frame => getHttpUrl(frame.url()))
          .filter((frameUrl): frameUrl is URL => Boolean(frameUrl))
          .map(frameUrl => [frameUrl.href, frameUrl]),
      ).values(),
    ];
    const frameOrigins = [
      ...new Map(
        frameUrls.map(frameUrl => [frameUrl.origin, frameUrl.origin]),
      ).values(),
    ];
    const warnings: string[] = [];
    let cookieCount: number | undefined;
    let cookieDomains: string[] = [];
    let cookieNames: string[] = [];
    let cookiesStatus = 'failed';
    let browserCacheStatus = 'no (not requested; browser-wide cache preserved)';
    let originStorageStatus = `failed`;
    let sessionStorageStatus = 'failed';
    const clearedStorageOrigins: string[] = [];
    const failedStorageOrigins: string[] = [];
    const clearedSessionStorageFrames: string[] = [];
    const failedSessionStorageFrames: string[] = [];
    const clearedCookieNames: string[] = [];
    const failedCookieNames: string[] = [];
    const clearedCookieScopes: string[] = [];
    const failedCookieScopes: string[] = [];

    try {
      const cookies = await browserContext.cookies(
        frameUrls.map(frameUrl => frameUrl.href),
      );
      cookieCount = cookies.length;
      cookieDomains = cookies.map(cookie => cookie.domain);
      cookieNames = cookies.map(cookie => cookie.name);

      const cookiesByKey = new Map(
        cookies.map(cookie => [
          `${cookie.name}\u0000${cookie.domain}\u0000${cookie.path}`,
          cookie,
        ]),
      );

      for (const cookie of cookiesByKey.values()) {
        try {
          await browserContext.clearCookies({
            name: cookie.name,
            domain: cookie.domain,
            path: cookie.path,
          });
          clearedCookieNames.push(cookie.name);
          clearedCookieScopes.push(formatCookieScope(cookie));
        } catch (error) {
          failedCookieNames.push(cookie.name);
          failedCookieScopes.push(formatCookieScope(cookie));
          warnings.push(
            `Failed to clear cookie ${formatCookieScope(cookie)}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      cookiesStatus = `${clearedCookieScopes.length}/${cookiesByKey.size} matching cookie scopes`;
      if (cookies.some(cookie => cookie.partitionKey)) {
        warnings.push(
          'Some matched cookies are partitioned. Patchright clearCookies filters by name/domain/path, so matching partitioned cookies may be cleared together.',
        );
      }
    } catch (error) {
      warnings.push(
        `Failed to inspect or clear cookies for current page frames: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const session = await browserContext.newCDPSession(page).catch(error => {
      warnings.push(
        `Failed to create CDP session for cache/origin storage cleanup: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    });

    if (session) {
      if (request.params.clearBrowserCache) {
        try {
          await session.send('Network.clearBrowserCache');
          browserCacheStatus = 'yes (browser-wide)';
        } catch (error) {
          browserCacheStatus = 'failed';
          warnings.push(
            `Failed to clear browser HTTP cache: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      try {
        for (const origin of frameOrigins) {
          try {
            await session.send('Storage.clearDataForOrigin', {
              origin,
              storageTypes: 'all',
            });
            clearedStorageOrigins.push(origin);
          } catch (error) {
            failedStorageOrigins.push(origin);
            warnings.push(
              `Failed to clear origin storage for ${origin}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        originStorageStatus = `${clearedStorageOrigins.length}/${frameOrigins.length} origins`;
      } catch (error) {
        warnings.push(
          `Failed to clear origin storage for current page frames: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        await session.detach().catch(error => {
          warnings.push(
            `Failed to detach CDP session: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
      }
    }

    for (const frame of page.frames()) {
      const frameUrl = getHttpUrl(frame.url());
      if (!frameUrl) {
        continue;
      }

      try {
        await frame.evaluate(() => {
          sessionStorage.clear();
        });
        clearedSessionStorageFrames.push(frameUrl.href);
      } catch (error) {
        failedSessionStorageFrames.push(frameUrl.href);
        warnings.push(
          `Failed to clear sessionStorage for frame ${frameUrl.href}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    sessionStorageStatus = `${clearedSessionStorageFrames.length}/${frameUrls.length} frames`;

    response.appendResponseLine(
      `Browser state cleanup completed for ${url.origin}`,
    );
    response.appendResponseLine(`URL: ${pageUrl}`);
    response.appendResponseLine(
      `Frame origins targeted: ${formatValues(frameOrigins)}`,
    );
    response.appendResponseLine(`Cookies cleared: ${cookiesStatus}`);
    response.appendResponseLine(
      `Cookies found before clearing: ${cookieCount ?? 'unknown'}`,
    );
    response.appendResponseLine(
      `Cookie domains matched: ${formatValues(cookieDomains)}`,
    );
    response.appendResponseLine(
      `Cookie names matched: ${formatValues(cookieNames)}`,
    );
    response.appendResponseLine(
      `Cookie names cleared: ${formatValues(clearedCookieNames)}`,
    );
    response.appendResponseLine(
      `Cookie names failed: ${formatValues(failedCookieNames)}`,
    );
    response.appendResponseLine(
      `Cookie scopes cleared: ${formatValues(clearedCookieScopes)}`,
    );
    response.appendResponseLine(
      `Cookie scopes failed: ${formatValues(failedCookieScopes)}`,
    );
    response.appendResponseLine(
      `Browser HTTP cache cleared: ${browserCacheStatus}`,
    );
    response.appendResponseLine(
      `Origin storage cleared: ${originStorageStatus}`,
    );
    response.appendResponseLine(
      `Origin storage types attempted: all (localStorage, IndexedDB, Cache Storage, Service Workers, WebSQL, file systems, storage buckets, shared storage, and related CDP-supported data)`,
    );
    response.appendResponseLine(
      `Origin storage cleared for: ${formatValues(clearedStorageOrigins)}`,
    );
    response.appendResponseLine(
      `Origin storage failed for: ${formatValues(failedStorageOrigins)}`,
    );
    response.appendResponseLine(
      `Session storage cleared: ${sessionStorageStatus}`,
    );
    response.appendResponseLine(
      `Session storage cleared for frames: ${formatValues(clearedSessionStorageFrames)}`,
    );
    response.appendResponseLine(
      `Session storage failed for frames: ${formatValues(failedSessionStorageFrames)}`,
    );

    response.appendResponseLine(`Warnings:`);
    if (!warnings.length) {
      response.appendResponseLine(`none`);
    }
    for (const warning of warnings) {
      response.appendResponseLine(`- ${warning}`);
    }

    response.appendResponseLine(
      'The page was not reloaded. Use navigate_page({type:"reload"}) to replay cookie generation.',
    );
    response.setStructuredContent({
      origin: url.origin,
      url: pageUrl,
      cookieScopesCleared: clearedCookieScopes.length,
      cookieScopesFailed: failedCookieScopes.length,
      browserCacheCleared: browserCacheStatus.startsWith('yes'),
      storageOriginsCleared: clearedStorageOrigins,
      storageOriginsFailed: failedStorageOrigins,
      sessionStorageFramesCleared: clearedSessionStorageFrames,
      sessionStorageFramesFailed: failedSessionStorageFrames,
      warnings,
    });
  },
});
