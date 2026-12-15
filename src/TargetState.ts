/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import type {CdpSessionProvider} from './CdpSessionProvider.js';
import type {DebuggerContext} from './DebuggerContext.js';
import type {
  BrowserContext,
  CDPSession,
  Debugger,
  Frame,
  Page,
} from './third_party/index.js';
import {ToolError} from './ToolError.js';
import {CLOSE_PAGE_ERROR} from './tools/ToolDefinition.js';

const DEFAULT_TIMEOUT = 5_000;
const NAVIGATION_TIMEOUT = 10_000;

interface TargetStateOptions {
  browserContext: BrowserContext;
  sessionProvider: CdpSessionProvider;
  debuggerContext: DebuggerContext;
  logger: Debugger;
  onPageBound?: (page: Page) => void;
  onPageUnbound?: (page: Page) => void;
}

interface AttachedDebuggerTarget {
  page: Page;
  frame: Frame | undefined;
  session: CDPSession;
}

function isFrameDetached(frame: Frame): boolean {
  return typeof frame.isDetached === 'function' && frame.isDetached();
}

function pageContainsFrame(page: Page, frame: Frame): boolean {
  if (typeof page.frames !== 'function') {
    return true;
  }
  return page.frames().includes(frame);
}

/**
 * Single source of truth for selected page, selected frame, and debugger target
 * attachment. Enforces valid state transitions when pages/frames attach, detach,
 * switch, or navigate.
 */
export class TargetState {
  #browserContext: BrowserContext;
  #sessionProvider: CdpSessionProvider;
  #debuggerContext: DebuggerContext;
  #logger: Debugger;
  #onPageBound?: (page: Page) => void;
  #onPageUnbound?: (page: Page) => void;

  #pages: Page[] = [];
  #selectedPage?: Page;
  #selectedFrame?: Frame;
  #attachedDebugger?: AttachedDebuggerTarget;

  constructor(options: TargetStateOptions) {
    this.#browserContext = options.browserContext;
    this.#sessionProvider = options.sessionProvider;
    this.#debuggerContext = options.debuggerContext;
    this.#logger = options.logger;
    this.#onPageBound = options.onPageBound;
    this.#onPageUnbound = options.onPageUnbound;
  }

  #onFrameDetached = (frame: Frame): void => {
    if (this.#selectedFrame === frame) {
      this.#selectedFrame = undefined;
    }
    if (this.#attachedDebugger?.frame === frame) {
      this.#attachedDebugger = undefined;
    }
  };

  #onFrameNavigated = (frame: Frame): void => {
    const page = this.#selectedPage;
    if (!page || frame !== page.mainFrame()) {
      return;
    }
    if (
      this.#selectedFrame &&
      (isFrameDetached(this.#selectedFrame) ||
        !pageContainsFrame(page, this.#selectedFrame))
    ) {
      this.#selectedFrame = undefined;
    }
    if (
      this.#attachedDebugger?.frame &&
      (isFrameDetached(this.#attachedDebugger.frame) ||
        !pageContainsFrame(page, this.#attachedDebugger.frame))
    ) {
      this.#attachedDebugger = undefined;
    }
  };

  #bindPage(page: Page): void {
    page.on('framedetached', this.#onFrameDetached);
    page.on('framenavigated', this.#onFrameNavigated);
    this.#onPageBound?.(page);
  }

  #unbindPage(page: Page): void {
    page.off('framedetached', this.#onFrameDetached);
    page.off('framenavigated', this.#onFrameNavigated);
    this.#onPageUnbound?.(page);
  }

  #setSelectedPageTimeouts(page: Page): void {
    page.setDefaultTimeout(DEFAULT_TIMEOUT);
    page.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT);
  }

  getPages(): Page[] {
    return this.#pages;
  }

  getPageByIdx(idx: number): Page {
    const page = this.#pages[idx];
    if (!page) {
      throw new Error('No page found');
    }
    return page;
  }

  isPageSelected(page: Page): boolean {
    return this.#selectedPage === page;
  }

  getSelectedPage(): Page {
    const page = this.#selectedPage;
    if (!page) {
      throw new Error('No page selected');
    }
    if (page.isClosed()) {
      throw new ToolError(
        'PRECONDITION_FAILED',
        'The selected page has been closed. Call select_page to see open pages.',
      );
    }
    return page;
  }

  /**
   * Returns the selected frame if it is still attached to the selected page;
   * otherwise resets frame selection back to the main frame so callers never
   * operate on a detached frame handle.
   */
  getSelectedFrame(): Frame {
    const page = this.getSelectedPage();
    if (this.#selectedFrame) {
      if (
        isFrameDetached(this.#selectedFrame) ||
        !pageContainsFrame(page, this.#selectedFrame)
      ) {
        this.#selectedFrame = undefined;
      } else {
        return this.#selectedFrame;
      }
    }
    return page.mainFrame();
  }

  /**
   * Returns the selected child frame if one is active and live, or undefined
   * when the main frame is selected.
   */
  getSelectedChildFrame(): Frame | undefined {
    const page = this.getSelectedPage();
    const frame = this.getSelectedFrame();
    return frame === page.mainFrame() ? undefined : frame;
  }

  async createPagesSnapshot(): Promise<Page[]> {
    const allPages = this.#browserContext.pages();
    this.#pages = allPages.filter(
      page => !page.url().startsWith('devtools://'),
    );

    if (!this.#selectedPage || this.#pages.indexOf(this.#selectedPage) === -1) {
      if (this.#pages.length > 0) {
        await this.selectPage(this.#pages[0]);
      } else {
        if (this.#selectedPage) {
          this.#unbindPage(this.#selectedPage);
        }
        this.#selectedPage = undefined;
        this.#selectedFrame = undefined;
        this.#attachedDebugger = undefined;
      }
    }

    return this.#pages;
  }

  async closePage(pageIdx: number): Promise<void> {
    if (this.#pages.length === 1) {
      throw new Error(CLOSE_PAGE_ERROR);
    }
    const page = this.getPageByIdx(pageIdx);
    await page.close({runBeforeUnload: false});
  }

  async resolveTargetSession(page: Page, frame?: Frame): Promise<CDPSession> {
    if (frame && frame !== page.mainFrame()) {
      if (isFrameDetached(frame)) {
        throw new ToolError(
          'CONFLICT',
          'The selected frame was detached. List frames and retry with the new frame index.',
          {retryable: true},
        );
      }
      try {
        return await this.#sessionProvider.getSession(frame);
      } catch (frameError) {
        if (isFrameDetached(frame)) {
          throw frameError;
        }
        // Same-origin iframes share the page's renderer process and CDP
        // session; only OOPIFs have an independent CDP target.
        return await this.#sessionProvider.getSession(page);
      }
    }
    return await this.#sessionProvider.getSession(page);
  }

  /**
   * Resolves the CDP session for the currently selected (page, frame) target.
   */
  async getCurrentTargetSession(): Promise<CDPSession> {
    const page = this.getSelectedPage();
    const childFrame = this.getSelectedChildFrame();
    return this.resolveTargetSession(page, childFrame);
  }

  async #attachDebuggerToTarget(
    page: Page,
    frame: Frame | undefined,
    options: {forceReinit?: boolean} = {},
  ): Promise<void> {
    const client = await this.resolveTargetSession(page, frame);

    if (
      !options.forceReinit &&
      this.#debuggerContext.isEnabled() &&
      this.#attachedDebugger?.session === client
    ) {
      // Underlying CDP session is unchanged (e.g., same-origin iframe <->
      // main frame). Update logical target without sending Debugger.disable.
      this.#attachedDebugger = {page, frame, session: client};
      return;
    }

    const savedBreakpoints = this.#debuggerContext.getBreakpoints();
    if (this.#debuggerContext.isEnabled()) {
      await this.#debuggerContext.disable({preserveBreakpoints: true});
    }
    this.#attachedDebugger = undefined;

    try {
      await this.#debuggerContext.enable(client);
      if (savedBreakpoints.length > 0) {
        await this.#debuggerContext.restoreBreakpoints(savedBreakpoints);
      }
      await this.#debuggerContext.restoreXHRBreakpoints();
      await this.#debuggerContext.restoreEventListenerBreakpoints();
      await this.#debuggerContext.restorePauseOnExceptions();
      this.#attachedDebugger = {page, frame, session: client};
    } catch (error) {
      this.#attachedDebugger = undefined;
      this.#logger('Failed to initialize debugger context', error);
      throw error;
    }
  }

  /**
   * Ensures DebuggerContext is enabled and attached to the currently selected
   * (page, frame) target. Safe and cheap to call on every debugger tool call:
   * when already attached to the current target, performs zero CDP calls.
   */
  async ensureDebuggerAttached(): Promise<void> {
    if (!this.#selectedPage) {
      return;
    }
    const page = this.getSelectedPage();
    const childFrame = this.getSelectedChildFrame();

    if (
      this.#debuggerContext.isEnabled() &&
      this.#attachedDebugger &&
      this.#attachedDebugger.page === page &&
      this.#attachedDebugger.frame === childFrame
    ) {
      return;
    }

    await this.#attachDebuggerToTarget(page, childFrame);
  }

  /**
   * Forces a full debugger disable + re-enable on the current target so Chrome
   * replays scriptParsed events (e.g., after a failed or same-document nav).
   */
  async reinitDebugger(isDebuggerInitialized: boolean): Promise<void> {
    if (!isDebuggerInitialized || !this.#selectedPage) {
      return;
    }
    const page = this.getSelectedPage();
    const childFrame = this.getSelectedChildFrame();
    await this.#attachDebuggerToTarget(page, childFrame, {forceReinit: true});
  }

  async selectPage(
    newPage: Page,
    options: {isDebuggerInitialized?: boolean} = {},
  ): Promise<void> {
    const oldPage = this.#selectedPage;
    const oldFrame = this.#selectedFrame;
    if (oldPage) {
      this.#unbindPage(oldPage);
    }
    this.#selectedPage = newPage;
    this.#selectedFrame = undefined;
    this.#bindPage(newPage);
    try {
      this.#setSelectedPageTimeouts(newPage);
      if (options.isDebuggerInitialized || this.#debuggerContext.isEnabled()) {
        await this.#attachDebuggerToTarget(newPage, undefined, {
          forceReinit: true,
        });
      }
    } catch (error) {
      this.#unbindPage(newPage);
      if (oldPage && !oldPage.isClosed()) {
        this.#selectedPage = oldPage;
        this.#selectedFrame =
          oldFrame && !isFrameDetached(oldFrame) ? oldFrame : undefined;
        this.#bindPage(oldPage);
        this.#setSelectedPageTimeouts(oldPage);
      }
      throw error;
    }
  }

  async selectFrame(frame: Frame): Promise<void> {
    const page = this.getSelectedPage();
    if (isFrameDetached(frame) || !pageContainsFrame(page, frame)) {
      throw new ToolError(
        'CONFLICT',
        'The selected frame was detached. List frames and retry with the new frame index.',
        {retryable: true},
      );
    }
    const desiredFrame = frame === page.mainFrame() ? undefined : frame;
    if (this.#debuggerContext.isEnabled()) {
      await this.#attachDebuggerToTarget(page, desiredFrame);
    }
    if (isFrameDetached(frame)) {
      throw new ToolError(
        'CONFLICT',
        'The selected frame was detached while its debugger session was being initialized. List frames and retry with the new frame index.',
        {retryable: true},
      );
    }
    this.#selectedFrame = desiredFrame;
  }

  async resetSelectedFrame(): Promise<void> {
    const page = this.getSelectedPage();
    this.#selectedFrame = undefined;
    if (this.#debuggerContext.isEnabled()) {
      await this.#attachDebuggerToTarget(page, undefined);
    }
  }

  /**
   * Synchronizes target state before a top-level page navigation:
   * resets any selected child frame back to the main frame, and if the
   * debugger was attached to a cross-origin child frame (OOPIF), re-attaches
   * it to the main page's CDP session before navigation starts.
   */
  async prepareForNavigation(): Promise<void> {
    const page = this.getSelectedPage();
    const hadChildFrame = this.#selectedFrame !== undefined;
    this.#selectedFrame = undefined;

    if (!this.#debuggerContext.isEnabled()) {
      return;
    }

    if (hadChildFrame || this.#attachedDebugger?.frame !== undefined) {
      // Only switches CDP session if the debugger was on a distinct OOPIF
      // session; same-origin iframes share the page session and avoid disable.
      await this.#attachDebuggerToTarget(page, undefined);
    }
    this.#debuggerContext.clearScripts();
  }

  dispose(): void {
    if (this.#selectedPage) {
      this.#unbindPage(this.#selectedPage);
    }
    this.#attachedDebugger = undefined;
    this.#selectedFrame = undefined;
  }
}
