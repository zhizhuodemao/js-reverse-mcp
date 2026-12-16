/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  BrowserContext,
  CDPSession,
  Frame,
  Page,
} from './third_party/index.js';

interface PendingSession {
  invalidated: boolean;
  promise: Promise<CDPSession>;
}

interface SessionCache<Target extends object> {
  sessions: WeakMap<Target, CDPSession>;
  pending: WeakMap<Target, PendingSession>;
}

function createSessionCache<Target extends object>(): SessionCache<Target> {
  return {
    sessions: new WeakMap<Target, CDPSession>(),
    pending: new WeakMap<Target, PendingSession>(),
  };
}

function isPageTarget(pageOrFrame: Page | Frame): pageOrFrame is Page {
  return (
    'context' in pageOrFrame &&
    typeof pageOrFrame.context === 'function' &&
    'mainFrame' in pageOrFrame
  );
}

/**
 * CDP Session cache layer for Playwright/Patchright.
 *
 * In Playwright, `context.newCDPSession(target)` is async and creates a new
 * session each time. This provider caches and deduplicates sessions per
 * Page/Frame.
 */
export class CdpSessionProvider {
  #pageCache = createSessionCache<Page>();
  #frameCache = createSessionCache<Frame>();
  #context: BrowserContext;

  constructor(context: BrowserContext) {
    this.#context = context;
  }

  /**
   * Get a cached CDP session for a page or OOPIF frame, creating one if needed.
   */
  getSession(pageOrFrame: Page): Promise<CDPSession>;
  getSession(pageOrFrame: Frame): Promise<CDPSession>;
  getSession(pageOrFrame: Page | Frame): Promise<CDPSession> {
    if (isPageTarget(pageOrFrame)) {
      return this.#getOrCreate(
        this.#pageCache,
        pageOrFrame,
        () => this.#context.newCDPSession(pageOrFrame),
        'CDP page session creation was invalidated',
      );
    }
    return this.#getOrCreate(
      this.#frameCache,
      pageOrFrame,
      () => this.#context.newCDPSession(pageOrFrame),
      'CDP frame session creation was invalidated',
    );
  }

  /**
   * Invalidate cached session for a page or frame.
   * Call this when the page/frame is closed or navigated.
   */
  invalidate(pageOrFrame: Page | Frame): void {
    if (isPageTarget(pageOrFrame)) {
      this.#invalidateTarget(this.#pageCache, pageOrFrame);
    } else {
      this.#invalidateTarget(this.#frameCache, pageOrFrame);
    }
  }

  #getOrCreate<Target extends object>(
    cache: SessionCache<Target>,
    target: Target,
    create: () => Promise<CDPSession>,
    invalidatedMessage: string,
  ): Promise<CDPSession> {
    const cached = cache.sessions.get(target);
    if (cached) {
      return Promise.resolve(cached);
    }
    const existing = cache.pending.get(target);
    if (existing) {
      return existing.promise;
    }

    const operation = create();
    const pending: PendingSession = {invalidated: false, promise: operation};
    const promise = operation
      .then(async session => {
        if (pending.invalidated || cache.pending.get(target) !== pending) {
          await session.detach().catch(() => undefined);
          throw new Error(invalidatedMessage);
        }
        cache.sessions.set(target, session);
        if (typeof session.on === 'function') {
          session.on('close', () => {
            if (cache.sessions.get(target) === session) {
              cache.sessions.delete(target);
            }
          });
        }
        return session;
      })
      .finally(() => {
        if (cache.pending.get(target) === pending) {
          cache.pending.delete(target);
        }
      });
    pending.promise = promise;
    cache.pending.set(target, pending);
    return promise;
  }

  #invalidateTarget<Target extends object>(
    cache: SessionCache<Target>,
    target: Target,
  ): void {
    const pending = cache.pending.get(target);
    if (pending) {
      pending.invalidated = true;
      cache.pending.delete(target);
    }
    const session = cache.sessions.get(target);
    if (session) {
      void session.detach().catch(() => undefined);
      cache.sessions.delete(target);
    }
  }
}
