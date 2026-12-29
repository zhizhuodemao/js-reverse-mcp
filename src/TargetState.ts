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
  isOwnFrameSession: boolean;
}

export type FrameSelection =
  | {kind: 'main'}
  | {kind: 'child'; frame: Frame}
  | {kind: 'invalidated'; reason: string};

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
  #frameSelection: FrameSelection = {kind: 'main'};
  #attachedDebugger?: AttachedDebuggerTarget;
  #checkFrameSession = false;
  #managedNavigationDepth = 0;
  #debuggerNeedsResync = false;

  constructor(options: TargetStateOptions) {
    this.#browserContext = options.browserContext;
    this.#sessionProvider = options.sessionProvider;
    this.#debuggerContext = options.debuggerContext;
    this.#logger = options.logger;
    this.#onPageBound = options.onPageBound;
    this.#onPageUnbound = options.onPageUnbound;
  }

  #markUnmanagedDocumentNavigation(): void {
    this.#debuggerContext.clearDOMBreakpoints();
    if (this.#debuggerContext.isEnabled()) {
      this.#debuggerNeedsResync = true;
    }
    if (this.#frameSelection.kind === 'child') {
      const page = this.#selectedPage;
      if (
        !page ||
        isFrameDetached(this.#frameSelection.frame) ||
        !pageContainsFrame(page, this.#frameSelection.frame)
      ) {
        this.#frameSelection = {
          kind: 'invalidated',
          reason: 'The selected iframe was detached during page navigation.',
        };
      }
    }
  }

  #onFrameDetached = (frame: Frame): void => {
    // Unconditionally drop DOM breakpoints scoped to any detached child frame,
    // even if the user had already switched back to the main frame.
    this.#debuggerContext.clearDOMBreakpointsForFrame(frame);
    if (
      this.#frameSelection.kind === 'child' &&
      this.#frameSelection.frame === frame
    ) {
      if (this.#managedNavigationDepth > 0) {
        this.#frameSelection = {kind: 'main'};
      } else {
        this.#frameSelection = {
          kind: 'invalidated',
          reason: 'The selected iframe was detached by the page.',
        };
      }
    }
    if (this.#attachedDebugger?.frame === frame) {
      this.#attachedDebugger = undefined;
    }
  };

  #onFrameNavigated = (frame: Frame): void => {
    const page = this.#selectedPage;
    if (!page) {
      return;
    }

    if (frame === page.mainFrame()) {
      // Do NOT clear DOM breakpoints or force debugger resync on main-frame
      // framenavigated: SPA history.pushState/replaceState fires framenavigated
      // without unloading the document. Full-document navigations are handled
      // by #onDomContentLoaded.
      if (this.#managedNavigationDepth > 0) {
        return;
      }
      if (
        this.#frameSelection.kind === 'child' &&
        (isFrameDetached(this.#frameSelection.frame) ||
          !pageContainsFrame(page, this.#frameSelection.frame))
      ) {
        this.#frameSelection = {
          kind: 'invalidated',
          reason: 'The selected iframe was detached by the page.',
        };
      }
      if (
        this.#attachedDebugger?.frame &&
        (isFrameDetached(this.#attachedDebugger.frame) ||
          !pageContainsFrame(page, this.#attachedDebugger.frame))
      ) {
        this.#attachedDebugger = undefined;
      }
      return;
    }

    // A child can enter or leave an independent renderer. Re-resolve its
    // session lazily, preserving the debugger when the session is unchanged.
    if (this.#attachedDebugger?.frame === frame) {
      this.#checkFrameSession = true;
    }
  };

  #onDomContentLoaded = (): void => {
    const page = this.#selectedPage;
    if (!page) {
      return;
    }
    if (this.#managedNavigationDepth > 0) {
      return;
    }
    this.#markUnmanagedDocumentNavigation();
  };

  #bindPage(page: Page): void {
    page.on('framedetached', this.#onFrameDetached);
    page.on('framenavigated', this.#onFrameNavigated);
    page.on('domcontentloaded', this.#onDomContentLoaded);
    this.#onPageBound?.(page);
  }

  #unbindPage(page: Page): void {
    page.off('framedetached', this.#onFrameDetached);
    page.off('framenavigated', this.#onFrameNavigated);
    page.off('domcontentloaded', this.#onDomContentLoaded);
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
      throw new ToolError(
        'INVALID_ARGUMENT',
        `No page found at index ${idx} (${this.#pages.length} open page(s)).`,
      );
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
   * Returns the live selected frame. If a previously selected child iframe was
   * detached asynchronously by the page, throws CONFLICT instead of silently
   * redirecting side-effecting operations onto the main page.
   */
  getSelectedFrame(): Frame {
    const page = this.getSelectedPage();
    if (this.#frameSelection.kind === 'invalidated') {
      throw new ToolError(
        'CONFLICT',
        `${this.#frameSelection.reason} Call select_frame(frameIdx=0) to target the main frame or list_frames to choose a live frame.`,
      );
    }
    if (this.#frameSelection.kind === 'child') {
      const frame = this.#frameSelection.frame;
      if (isFrameDetached(frame) || !pageContainsFrame(page, frame)) {
        this.#frameSelection = {
          kind: 'invalidated',
          reason: 'The selected iframe was detached by the page.',
        };
        throw new ToolError(
          'CONFLICT',
          `${this.#frameSelection.reason} Call select_frame(frameIdx=0) to target the main frame or list_frames to choose a live frame.`,
        );
      }
      return frame;
    }
    return page.mainFrame();
  }

  /**
   * Non-throwing selected-frame reader for recovery/listing tools (list_pages,
   * list_frames). Returns undefined if the previously selected child frame is
   * invalidated.
   */
  getSelectedFrameIfLive(): Frame | undefined {
    const page = this.getSelectedPage();
    if (this.#frameSelection.kind === 'invalidated') {
      return undefined;
    }
    if (this.#frameSelection.kind === 'child') {
      const frame = this.#frameSelection.frame;
      if (isFrameDetached(frame) || !pageContainsFrame(page, frame)) {
        this.#frameSelection = {
          kind: 'invalidated',
          reason: 'The selected iframe was detached by the page.',
        };
        return undefined;
      }
      return frame;
    }
    return page.mainFrame();
  }

  /**
   * Returns true when a previously selected child iframe has been detached and
   * the caller has not yet explicitly re-selected a live frame.
   */
  isFrameSelectionInvalidated(): boolean {
    const page = this.#selectedPage;
    if (!page || page.isClosed()) {
      return false;
    }
    return this.getSelectedFrameIfLive() === undefined;
  }

  /**
   * Returns the selected child frame if one is active and live, or undefined
   * when the main frame is selected or the child frame is invalidated.
   */
  getSelectedChildFrame(): Frame | undefined {
    const page = this.getSelectedPage();
    const frame = this.getSelectedFrameIfLive();
    return frame && frame !== page.mainFrame() ? frame : undefined;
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
        this.#frameSelection = {kind: 'main'};
        this.#attachedDebugger = undefined;
        this.#debuggerNeedsResync = false;
      }
    }

    return this.#pages;
  }

  async closePage(pageIdx: number): Promise<void> {
    const page = this.getPageByIdx(pageIdx);
    if (this.#pages.length <= 1) {
      throw new ToolError('PRECONDITION_FAILED', CLOSE_PAGE_ERROR);
    }
    await page.close({runBeforeUnload: false});
  }

  async #resolveTargetSessionWithKind(
    page: Page,
    frame?: Frame,
  ): Promise<{session: CDPSession; isOwnFrameSession: boolean}> {
    if (frame && frame !== page.mainFrame()) {
      if (isFrameDetached(frame)) {
        throw new ToolError(
          'CONFLICT',
          'The selected frame was detached. List frames and retry with the new frame index.',
          {retryable: true},
        );
      }
      try {
        const session = await this.#sessionProvider.getSession(frame);
        return {session, isOwnFrameSession: true};
      } catch (frameError) {
        this.#sessionProvider.invalidate(frame);
        if (isFrameDetached(frame)) {
          throw frameError;
        }
        // Same-origin iframes share the page's renderer process and CDP
        // session; only OOPIFs have an independent CDP target.
        const session = await this.#sessionProvider.getSession(page);
        return {session, isOwnFrameSession: false};
      }
    }
    const session = await this.#sessionProvider.getSession(page);
    return {session, isOwnFrameSession: false};
  }

  async resolveTargetSession(page: Page, frame?: Frame): Promise<CDPSession> {
    const {session} = await this.#resolveTargetSessionWithKind(page, frame);
    return session;
  }

  isSelectedFrameOwnCdpTarget(): boolean {
    return this.#attachedDebugger?.isOwnFrameSession === true;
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
    this.#checkFrameSession = false;
    let resolved = await this.#resolveTargetSessionWithKind(page, frame);

    if (
      !options.forceReinit &&
      this.#debuggerContext.isEnabled() &&
      this.#attachedDebugger?.session === resolved.session
    ) {
      // Underlying CDP session is unchanged (e.g., same-origin iframe <->
      // main frame). Update logical target without sending Debugger.disable.
      this.#attachedDebugger = {
        page,
        frame,
        session: resolved.session,
        isOwnFrameSession: resolved.isOwnFrameSession,
      };
      return;
    }

    const savedBreakpoints = this.#debuggerContext.getBreakpoints();
    if (this.#debuggerContext.isEnabled()) {
      await this.#debuggerContext.disable({preserveBreakpoints: true});
    }
    this.#attachedDebugger = undefined;

    try {
      try {
        await this.#debuggerContext.enable(resolved.session);
      } catch (enableError) {
        if (frame && !isFrameDetached(frame)) {
          // A cached OOPIF session can close when the child frame navigates to
          // a same-origin URL; evict the stale frame session and re-resolve.
          this.#sessionProvider.invalidate(frame);
          const fallback = await this.#resolveTargetSessionWithKind(
            page,
            frame,
          );
          if (fallback.session !== resolved.session) {
            resolved = fallback;
            await this.#debuggerContext.enable(resolved.session);
          } else {
            throw enableError;
          }
        } else {
          throw enableError;
        }
      }
      if (savedBreakpoints.length > 0) {
        await this.#debuggerContext.restoreBreakpoints(savedBreakpoints);
      }
      await this.#debuggerContext.restoreXHRBreakpoints();
      await this.#debuggerContext.restoreEventListenerBreakpoints();
      await this.#debuggerContext.restorePauseOnExceptions();
      this.#attachedDebugger = {
        page,
        frame,
        session: resolved.session,
        isOwnFrameSession: resolved.isOwnFrameSession,
      };
      this.#debuggerNeedsResync = false;
    } catch (error) {
      this.#attachedDebugger = undefined;
      this.#logger('Failed to initialize debugger context', error);
      throw error;
    }
  }

  /**
   * Ensures DebuggerContext is enabled and attached to the currently selected
   * (page, frame) target. Throws CONFLICT if the selected child iframe was
   * asynchronously detached by the page so debugger tools never silently fall
   * back to the main page.
   */
  async ensureDebuggerAttached(): Promise<void> {
    if (!this.#selectedPage) {
      return;
    }
    const page = this.getSelectedPage();
    const selectedFrame = this.getSelectedFrame();
    const childFrame =
      selectedFrame === page.mainFrame() ? undefined : selectedFrame;

    if (this.#debuggerNeedsResync && !this.#debuggerContext.isPaused()) {
      await this.#attachDebuggerToTarget(page, childFrame, {forceReinit: true});
      return;
    }

    if (
      this.#debuggerContext.isEnabled() &&
      this.#attachedDebugger &&
      !this.#checkFrameSession &&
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
    // Re-enabling the same target resumes paused JS and discards local breakpoints.
    if (newPage === oldPage) {
      if (this.#frameSelection.kind !== 'main') {
        await this.selectFrame(newPage.mainFrame());
      }
      return;
    }
    const oldSelection = this.#frameSelection;
    if (oldPage) {
      this.#unbindPage(oldPage);
    }
    this.#selectedPage = newPage;
    this.#frameSelection = {kind: 'main'};
    this.#debuggerNeedsResync = false;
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
        this.#frameSelection =
          oldSelection.kind === 'child' && isFrameDetached(oldSelection.frame)
            ? {
                kind: 'invalidated',
                reason: 'The selected iframe was detached by the page.',
              }
            : oldSelection;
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
    this.#frameSelection = desiredFrame
      ? {kind: 'child', frame: desiredFrame}
      : {kind: 'main'};
  }

  async resetSelectedFrame(): Promise<void> {
    const page = this.getSelectedPage();
    this.#frameSelection = {kind: 'main'};
    if (this.#debuggerContext.isEnabled()) {
      await this.#attachDebuggerToTarget(page, undefined);
    }
  }

  /**
   * Runs a managed top-level navigation (`navigate_page`), suppressing
   * unmanaged-navigation resync flags while resetting any selected child frame
   * back to the main frame. Script eviction follows CDP document commits.
   */
  async runManagedNavigation<T>(action: () => Promise<T>): Promise<T> {
    await this.prepareForNavigation();
    this.#managedNavigationDepth++;
    try {
      return await action();
    } finally {
      this.#managedNavigationDepth = Math.max(
        0,
        this.#managedNavigationDepth - 1,
      );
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
    const hadChildFrame = this.#frameSelection.kind !== 'main';
    this.#frameSelection = {kind: 'main'};
    this.#debuggerNeedsResync = false;

    if (!this.#debuggerContext.isEnabled()) {
      return;
    }

    if (hadChildFrame || this.#attachedDebugger?.frame !== undefined) {
      // Only switches CDP session if the debugger was on a distinct OOPIF
      // session; same-origin iframes share the page session and avoid disable.
      await this.#attachDebuggerToTarget(page, undefined);
    }
  }

  dispose(): void {
    if (this.#selectedPage) {
      this.#unbindPage(this.#selectedPage);
    }
    this.#attachedDebugger = undefined;
    this.#frameSelection = {kind: 'main'};
    this.#debuggerNeedsResync = false;
  }
}
