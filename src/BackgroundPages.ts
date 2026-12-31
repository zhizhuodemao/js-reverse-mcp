/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import type {BrowserContext, CDPSession, Page} from './third_party/index.js';

// Chrome can emit a page before createTarget replies. A user can also open
// another tab at the same time. Match the CDP target, never the tab order.
async function matchesTarget(context: BrowserContext, page: Page, id: string) {
  const session = await context.newCDPSession(page);
  try {
    const {targetInfo} = await session.send('Target.getTargetInfo');
    return targetInfo.targetId === id;
  } finally {
    await session.detach().catch(() => undefined);
  }
}

async function findPage(
  context: BrowserContext,
  previous: Set<Page>,
  id: string,
  signal?: AbortSignal,
) {
  // createTarget may have replied after the MCP request was cancelled.
  signal?.throwIfAborted();
  const found = Promise.withResolvers<Page>();
  let lastError: unknown;
  const check = (page: Page) => {
    if (previous.has(page) || page.isClosed()) return;
    void matchesTarget(context, page, id).then(
      matches => {
        if (matches && !page.isClosed()) found.resolve(page);
      },
      error => {
        // An unrelated popup may be inaccessible or close while we attach.
        // Only a matching target can complete this operation.
        lastError = error;
      },
    );
  };
  const closed = () => found.reject(new Error('Browser context closed'));
  const cancelled = () => found.reject(signal?.reason);
  const timer = setTimeout(
    () =>
      found.reject(
        new Error('Timed out waiting for the background tab', {
          cause: lastError,
        }),
      ),
    10000,
  );
  signal?.addEventListener('abort', cancelled, {once: true});
  context.on('close', closed);
  context.on('page', check);
  try {
    context.pages().forEach(check);
    return await found.promise;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancelled);
    context.off('page', check);
    context.off('close', closed);
  }
}

export class BackgroundPages {
  #startupPage?: Page;
  #contextId?: string;

  constructor(private readonly context: BrowserContext) {}

  // Only called for a browser we just launched. An external CDP connection
  // uses its default context and never lends us its existing tabs.
  async initializeWindow(isolated: boolean) {
    this.#startupPage = await this.#createPage(isolated);
  }

  async newPage(signal?: AbortSignal): Promise<Page> {
    signal?.throwIfAborted();
    const blank = this.#startupPage;
    this.#startupPage = undefined;
    if (blank && !blank.isClosed() && blank.url() === 'about:blank') {
      return blank;
    }
    return await this.#createPage(false, signal);
  }

  async #createPage(
    initializeIsolated: boolean,
    signal?: AbortSignal,
  ): Promise<Page> {
    const browser = this.context.browser();
    if (!browser) throw new Error('Background mode requires Chrome CDP');
    const cdp = await browser.newBrowserCDPSession();
    try {
      if (initializeIsolated) {
        // The owned browser has exactly one incognito context at startup.
        // Never silently open an isolated tab in the default profile.
        const {browserContextIds} = await cdp.send('Target.getBrowserContexts');
        if (browserContextIds.length !== 1) {
          throw new Error('Could not identify the isolated Chrome context');
        }
        this.#contextId = browserContextIds[0];
      }
      return await this.#openTarget(cdp, signal);
    } finally {
      await cdp.detach().catch(() => undefined);
    }
  }

  async #openTarget(cdp: CDPSession, signal?: AbortSignal): Promise<Page> {
    signal?.throwIfAborted();
    const previous = new Set(this.context.pages());
    const {targetId} = await cdp.send('Target.createTarget', {
      url: 'about:blank',
      background: true,
      focus: false,
      browserContextId: this.#contextId,
      ...(previous.size
        ? {}
        : {newWindow: true, windowState: 'minimized' as const}),
    });
    try {
      const page = await findPage(this.context, previous, targetId, signal);
      signal?.throwIfAborted();
      return page;
    } catch (error) {
      await cdp.send('Target.closeTarget', {targetId}).catch(() => undefined);
      throw error;
    }
  }
}
