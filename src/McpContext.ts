/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {constants as fsConstants} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type {BackgroundPages} from './BackgroundPages.js';
import {CdpSessionProvider} from './CdpSessionProvider.js';
import {DebuggerContext} from './DebuggerContext.js';
import {extractUrlLikeFromDevToolsTitle, urlsEqual} from './DevtoolsUtils.js';
import type {TrafficSummary} from './domains/websocket/analyzeTraffic.js';
import {assertLocalFileWriteAllowed} from './LocalFileAccess.js';
import {NetworkCollector} from './PageCollector.js';
import type {RequestInitiator} from './PageCollector.js';
import {TargetState} from './TargetState.js';
import type {
  BrowserContext,
  Debugger,
  Dialog,
  Frame,
  HTTPRequest,
  Page,
} from './third_party/index.js';
import {ToolError} from './ToolError.js';
import type {
  Context,
  DeviceEmulationOptions,
  DeviceEmulationState,
  DevToolsData,
  InitScriptEntry,
  ToolCapability,
} from './tools/ToolDefinition.js';
import {createPositiveIdGenerator} from './utils/idGenerator.js';
import {WaitForHelper} from './WaitForHelper.js';
import type {WebSocketData} from './WebSocketCollector.js';
import {WebSocketCollector} from './WebSocketCollector.js';

// CDP identifiers are session-local and can collide across tabs.
const nextInitScriptId = createPositiveIdGenerator();
const MAX_TRAFFIC_SUMMARY_CACHE_ENTRIES = 100;

function getExtensionFromMimeType(mimeType: string) {
  switch (mimeType) {
    case 'image/png':
      return 'png';
    case 'image/jpeg':
      return 'jpeg';
    case 'image/webp':
      return 'webp';
  }
  throw new Error(`No mapping for Mime type ${mimeType}.`);
}

type InitScriptRecord =
  | {entry: InitScriptEntry; cdpIdentifier: string; disposable?: undefined}
  | {
      entry: InitScriptEntry;
      cdpIdentifier?: undefined;
      disposable: {dispose(): Promise<void>};
    };

export class McpContext implements Context {
  browserContext: BrowserContext;
  sessionProvider: CdpSessionProvider;
  logger: Debugger;

  #pageToDevToolsPage = new Map<Page, Page>();
  #networkCollector: NetworkCollector;
  #webSocketCollector: WebSocketCollector;

  #debuggerContext: DebuggerContext = new DebuggerContext();
  #targetState: TargetState;

  #trafficSummaryCache = new WeakMap<
    Page,
    Map<number, {version: number; summary: TrafficSummary}>
  >();
  #initScripts = new WeakMap<Page, Map<string, InitScriptRecord>>();
  #blockedUrls = new WeakMap<Page, string[]>();
  #deviceEmulation = new WeakMap<Page, DeviceEmulationState>();

  private constructor(
    browserContext: BrowserContext,
    logger: Debugger,
    private readonly backgroundPages?: BackgroundPages,
  ) {
    this.browserContext = browserContext;
    this.sessionProvider = new CdpSessionProvider(browserContext);
    this.logger = logger;

    this.#targetState = new TargetState({
      browserContext: this.browserContext,
      sessionProvider: this.sessionProvider,
      debuggerContext: this.#debuggerContext,
      logger: this.logger,
      onPageBound: page => page.on('dialog', this.#dialogHandler),
      onPageUnbound: page => page.off('dialog', this.#dialogHandler),
    });

    this.#networkCollector = new NetworkCollector(
      this.browserContext,
      this.sessionProvider,
      undefined,
    );

    this.#webSocketCollector = new WebSocketCollector(
      this.browserContext,
      this.sessionProvider,
    );
  }

  #initializedCapabilities = new Set<ToolCapability>();
  #capabilityInitializers = new Map<ToolCapability, Promise<void>>();
  #wsCaptureJustInitialized = false;

  async #init() {
    await this.createPagesSnapshot();
    // NOTE: addInitScript is already called in browser.ts (launch/connect).
    // Do NOT call it again here — double injection causes scripts to run twice
    // per page load, which can create detectable discrepancies.

    // Initialize Playwright-level listeners early so that page load requests
    // are captured immediately. These only register Node.js event listeners on
    // Playwright objects — no extra CDP domains are activated, so anti-bot
    // systems cannot detect them.
    await this.#networkCollector.init();

    // NOTE: CDP-heavy collectors (initiator collection, WebSocket CDP events,
    // Debugger.enable) are NOT initialized here.
    // They are lazily initialized on first tool use that needs them,
    // via ensureCapabilities(). This prevents unrelated CDP domain activation
    // from leaking automation signals during page navigation.
  }

  /**
   * Lazily initialize CDP-dependent collectors (network, websocket, debugger).
   * Called before any tool that needs collected data.
   * This defers CDP domain activation so that page navigations happen in a
   * "clean" state without Debugger/Network/Runtime domains enabled.
   */
  async ensureCapabilities(
    capabilities: readonly ToolCapability[],
  ): Promise<void> {
    for (const capability of capabilities) {
      await this.#ensureCapability(capability);
    }
  }

  async #ensureCapability(capability: ToolCapability): Promise<void> {
    if (this.#initializedCapabilities.has(capability)) {
      // A popup can be created by the page between tool calls, or frame
      // selection / detachment may have shifted the active debugger target.
      // Keep collectors and debugger attachment synchronized with TargetState.
      if (capability === 'network') {
        await this.#networkCollector.initCdp();
      } else if (capability === 'websocket') {
        this.#wsCaptureJustInitialized = false;
        await this.#webSocketCollector.init();
      } else if (capability === 'debugger') {
        try {
          await this.#targetState.ensureDebuggerAttached();
        } catch (error) {
          this.#initializedCapabilities.delete('debugger');
          throw error;
        }
      }
      return;
    }
    const pending = this.#capabilityInitializers.get(capability);
    if (pending) {
      await pending;
      return;
    }

    const initializer = (async () => {
      this.logger(`Initializing capability: ${capability}`);
      switch (capability) {
        case 'network':
          await this.#networkCollector.initCdp();
          break;
        case 'websocket':
          await this.#webSocketCollector.init();
          this.#wsCaptureJustInitialized = true;
          break;
        case 'debugger':
          await this.#targetState.ensureDebuggerAttached();
          break;
        case 'devtools-ui':
          await this.detectOpenDevToolsWindows();
          break;
      }
      this.#initializedCapabilities.add(capability);
    })();
    this.#capabilityInitializers.set(capability, initializer);
    try {
      await initializer;
    } finally {
      this.#capabilityInitializers.delete(capability);
    }
  }

  dispose() {
    this.#targetState.dispose();
    this.#networkCollector.dispose();
    this.#webSocketCollector.dispose();
    void this.#debuggerContext.disable();
  }

  /**
   * Get the debugger context for script/breakpoint management.
   */
  get debuggerContext(): DebuggerContext {
    return this.#debuggerContext;
  }

  /**
   * Reinitialize the debugger for the current target.
   * Clears stale script IDs, re-enables the debugger to receive fresh
   * scriptParsed events, and restores any previously set breakpoints.
   */
  async reinitDebugger(): Promise<void> {
    if (!this.#initializedCapabilities.has('debugger')) return;
    try {
      await this.#targetState.reinitDebugger(true);
    } catch (error) {
      // The capability is no longer ready. A later debugger tool call will
      // retry initialization through the normal single-flight path.
      this.#initializedCapabilities.delete('debugger');
      throw error;
    }
  }

  async prepareForNavigation(): Promise<void> {
    try {
      await this.#targetState.prepareForNavigation();
    } catch (error) {
      if (!this.#debuggerContext.isEnabled()) {
        this.#initializedCapabilities.delete('debugger');
      }
      throw error;
    }
  }

  async runManagedNavigation<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await this.#targetState.runManagedNavigation(action);
    } catch (error) {
      if (!this.#debuggerContext.isEnabled()) {
        this.#initializedCapabilities.delete('debugger');
      }
      throw error;
    }
  }

  static async from(
    browserContext: BrowserContext,
    logger: Debugger,
    backgroundPages?: BackgroundPages,
  ) {
    const context = new McpContext(browserContext, logger, backgroundPages);
    await context.#init();
    return context;
  }

  resolveCdpRequestId(cdpRequestId: string): number | undefined {
    const selectedPage = this.getSelectedPage();
    if (!cdpRequestId) {
      this.logger('no network request');
      return;
    }
    const request = this.#networkCollector.find(selectedPage, request => {
      return this.#networkCollector.getCdpRequestId(request) === cdpRequestId;
    });
    if (!request) {
      this.logger('no network request for ' + cdpRequestId);
      return;
    }
    return this.#networkCollector.getIdForResource(request);
  }

  getNetworkRequests(): HTTPRequest[] {
    const page = this.getSelectedPage();
    return this.#networkCollector.getData(page);
  }

  clearNetworkRequests(): {requestCount: number; reclaimedBytes: number} {
    const page = this.getSelectedPage();
    return this.#networkCollector.clear(page);
  }

  get background(): boolean {
    return this.backgroundPages !== undefined;
  }

  async newPage(signal?: AbortSignal): Promise<Page> {
    const page = this.backgroundPages
      ? await this.backgroundPages.newPage(signal)
      : await this.browserContext.newPage();
    await this.createPagesSnapshot();
    await this.selectPage(page);
    // Always add to network collector — its Playwright listeners are active
    // from startup. addPage() internally handles CDP setup if initCdp() has
    // already been called.
    await this.#networkCollector.addPage(page);
    // WebSocket collector is fully CDP-based, only add if initialized.
    if (this.#initializedCapabilities.has('websocket')) {
      await this.#webSocketCollector.addPage(page);
    }
    return page;
  }
  async closePage(pageIdx: number): Promise<void> {
    await this.#targetState.closePage(pageIdx);
  }

  async stopPageLoading(page: Page): Promise<void> {
    const session = await this.sessionProvider.getSession(page);
    await session.send('Page.stopLoading');
  }

  /**
   * Interrupt the currently running Runtime evaluation without forcing
   * Debugger.enable when the debugger capability was not requested.
   */
  async terminateExecution(): Promise<void> {
    if (this.#debuggerContext.isEnabled()) {
      await this.#debuggerContext.terminateExecution();
      return;
    }
    const session = await this.#targetState.getCurrentTargetSession();
    await session.send('Runtime.terminateExecution');
  }

  async addInitScript(
    source: string,
    name?: string,
    allFrames = false,
  ): Promise<InitScriptEntry> {
    const page = this.getSelectedPage();
    let recordWithoutEntry:
      | {cdpIdentifier: string; disposable?: undefined}
      | {cdpIdentifier?: undefined; disposable: {dispose(): Promise<void>}};

    if (allFrames) {
      // Pure-CDP cross-frame/OOPIF injection (bypasses Patchright's
      // Fetch-based installInjectRoute HTML/CSP rewriting).
      const disposable = await page.addCdpInitScript(source);
      recordWithoutEntry = {disposable};
    } else {
      const session = await this.sessionProvider.getSession(page);
      // Chromium only runs Page.addScriptToEvaluateOnNewDocument hooks on
      // sessions where the Page domain is enabled.
      await session.send('Page.enable');
      const result = (await session.send(
        'Page.addScriptToEvaluateOnNewDocument',
        {
          source,
        },
      )) as {identifier: string};
      recordWithoutEntry = {cdpIdentifier: result.identifier};
    }

    const entry: InitScriptEntry = {
      id: String(nextInitScriptId()),
      ...(name ? {name} : {}),
      source,
      allFrames,
      createdAt: Date.now(),
    };
    let pageScripts = this.#initScripts.get(page);
    if (!pageScripts) {
      pageScripts = new Map();
      this.#initScripts.set(page, pageScripts);
    }
    pageScripts.set(entry.id, {entry, ...recordWithoutEntry});
    return entry;
  }

  listInitScripts(): InitScriptEntry[] {
    const page = this.getSelectedPage();
    const pageScripts = this.#initScripts.get(page);
    return pageScripts
      ? Array.from(pageScripts.values(), record => record.entry)
      : [];
  }

  async removeInitScript(id: string): Promise<void> {
    const page = this.getSelectedPage();
    const pageScripts = this.#initScripts.get(page);
    const record = pageScripts?.get(id);
    if (!pageScripts || !record) {
      throw new ToolError(
        'NOT_FOUND',
        `Init script "${id}" was not found on the selected page.`,
      );
    }
    if (record.disposable) {
      await record.disposable.dispose();
    } else {
      const session = await this.sessionProvider.getSession(page);
      await session.send('Page.removeScriptToEvaluateOnNewDocument', {
        identifier: record.cdpIdentifier,
      });
    }
    pageScripts.delete(id);
  }

  async clearInitScripts(): Promise<{
    removedIds: string[];
    failedIds: string[];
  }> {
    const page = this.getSelectedPage();
    const pageScripts = this.#initScripts.get(page);
    if (!pageScripts || pageScripts.size === 0) {
      return {removedIds: [], failedIds: []};
    }
    let session:
      | Awaited<ReturnType<CdpSessionProvider['getSession']>>
      | undefined;
    const removedIds: string[] = [];
    const failedIds: string[] = [];
    for (const [id, record] of pageScripts) {
      try {
        if (record.disposable) {
          await record.disposable.dispose();
        } else {
          session ??= await this.sessionProvider.getSession(page);
          await session.send('Page.removeScriptToEvaluateOnNewDocument', {
            identifier: record.cdpIdentifier,
          });
        }
        pageScripts.delete(id);
        removedIds.push(id);
      } catch {
        failedIds.push(id);
      }
    }
    return {removedIds, failedIds};
  }

  async setBlockedUrls(urls: string[]): Promise<string[]> {
    const page = this.getSelectedPage();
    const session = await this.sessionProvider.getSession(page);
    const deduped = [...new Set(urls)];
    await session.send('Network.setBlockedURLs', {urls: deduped});
    this.#blockedUrls.set(page, deduped);
    return [...deduped];
  }

  getBlockedUrls(): string[] {
    const page = this.getSelectedPage();
    return [...(this.#blockedUrls.get(page) ?? [])];
  }

  async #applyEmulationOverrides(
    session: Awaited<ReturnType<CdpSessionProvider['getSession']>>,
    options: DeviceEmulationOptions,
  ): Promise<void> {
    if (options.width !== undefined && options.height !== undefined) {
      await session.send('Emulation.setDeviceMetricsOverride', {
        width: options.width,
        height: options.height,
        deviceScaleFactor: options.deviceScaleFactor ?? 2,
        mobile: options.mobile ?? true,
      });
    }

    if (options.hasTouch !== undefined) {
      await session.send('Emulation.setTouchEmulationEnabled', {
        enabled: options.hasTouch,
        ...(options.hasTouch ? {maxTouchPoints: 5} : {}),
      });
    }

    if (options.userAgent !== undefined) {
      await session.send('Emulation.setUserAgentOverride', {
        userAgent: options.userAgent,
        ...(options.locale ? {acceptLanguage: options.locale} : {}),
        ...(options.platform ? {platform: options.platform} : {}),
      });
    }

    if (options.locale !== undefined) {
      try {
        await session.send('Emulation.setLocaleOverride', {
          locale: options.locale,
        });
      } catch (error) {
        // Chromium throws if another override is already active with the same locale.
        const msg = error instanceof Error ? error.message : String(error);
        if (!/Another locale override is already in effect/i.test(msg)) {
          throw error;
        }
      }
    }

    if (options.timezoneId !== undefined) {
      await session.send('Emulation.setTimezoneOverride', {
        timezoneId: options.timezoneId,
      });
    }
  }

  async #clearEmulationOverrides(
    session: Awaited<ReturnType<CdpSessionProvider['getSession']>>,
  ): Promise<void> {
    await session
      .send('Emulation.clearDeviceMetricsOverride')
      .catch(() => undefined);
    await session
      .send('Emulation.setTouchEmulationEnabled', {enabled: false})
      .catch(() => undefined);
    await session
      .send('Emulation.setUserAgentOverride', {userAgent: ''})
      .catch(() => undefined);
    await session
      .send('Emulation.setLocaleOverride', {})
      .catch(() => undefined);
    await session
      .send('Emulation.setTimezoneOverride', {timezoneId: ''})
      .catch(() => undefined);
  }

  async emulateDevice(
    options: DeviceEmulationOptions,
  ): Promise<DeviceEmulationState> {
    const page = this.getSelectedPage();
    const session = await this.sessionProvider.getSession(page);
    const prev = this.#deviceEmulation.get(page);

    try {
      await this.#applyEmulationOverrides(session, options);
    } catch (error) {
      // Roll back partial overrides so browser state matches #deviceEmulation.
      await this.#clearEmulationOverrides(session);
      if (prev?.active) {
        await this.#applyEmulationOverrides(session, prev).catch(
          () => undefined,
        );
      }
      throw error;
    }

    const base = prev ?? {active: false};
    const next: DeviceEmulationState = {
      active: true,
      preset: options.preset ?? base.preset,
      width: options.width ?? base.width,
      height: options.height ?? base.height,
      deviceScaleFactor:
        options.width !== undefined
          ? (options.deviceScaleFactor ?? 2)
          : base.deviceScaleFactor,
      mobile:
        options.width !== undefined ? (options.mobile ?? true) : base.mobile,
      hasTouch: options.hasTouch ?? base.hasTouch,
      userAgent: options.userAgent ?? base.userAgent,
      locale: options.locale ?? base.locale,
      timezoneId: options.timezoneId ?? base.timezoneId,
    };
    this.#deviceEmulation.set(page, next);
    return {...next};
  }

  async resetDeviceEmulation(): Promise<void> {
    const page = this.getSelectedPage();
    const session = await this.sessionProvider.getSession(page);
    await this.#clearEmulationOverrides(session);
    this.#deviceEmulation.delete(page);
  }

  getNetworkRequestById(reqid: number): HTTPRequest {
    return this.#networkCollector.getById(this.getSelectedPage(), reqid);
  }

  getSelectedPage(): Page {
    return this.#targetState.getSelectedPage();
  }

  getPageByIdx(idx: number): Page {
    return this.#targetState.getPageByIdx(idx);
  }

  #dialogHandler = (dialog: Dialog): void => {
    this.logger(
      `Auto-dismissing browser dialog (${dialog.type()}): ${dialog.message()}`,
    );
    void dialog.dismiss().catch(() => {
      // Dialog may already have been closed by navigation or page teardown.
    });
  };

  isPageSelected(page: Page): boolean {
    return this.#targetState.isPageSelected(page);
  }

  async selectPage(newPage: Page): Promise<void> {
    try {
      await this.#targetState.selectPage(newPage, {
        isDebuggerInitialized: this.#initializedCapabilities.has('debugger'),
      });
    } catch (error) {
      if (!this.#debuggerContext.isEnabled()) {
        this.#initializedCapabilities.delete('debugger');
      }
      throw error;
    }
  }

  getSelectedFrame(): Frame {
    return this.#targetState.getSelectedFrame();
  }

  getSelectedFrameIfLive(): Frame | undefined {
    return this.#targetState.getSelectedFrameIfLive();
  }

  isFrameSelectionInvalidated(): boolean {
    return this.#targetState.isFrameSelectionInvalidated();
  }

  isSelectedFrameOwnCdpTarget(): boolean {
    return this.#targetState.isSelectedFrameOwnCdpTarget();
  }

  async selectFrame(frame: Frame): Promise<void> {
    try {
      await this.#targetState.selectFrame(frame);
    } catch (error) {
      if (!this.#debuggerContext.isEnabled()) {
        this.#initializedCapabilities.delete('debugger');
      }
      throw error;
    }
  }

  async resetSelectedFrame(): Promise<void> {
    try {
      await this.#targetState.resetSelectedFrame();
    } catch (error) {
      if (!this.#debuggerContext.isEnabled()) {
        this.#initializedCapabilities.delete('debugger');
      }
      throw error;
    }
  }

  /**
   * Creates a snapshot of the pages.
   */
  async createPagesSnapshot(): Promise<Page[]> {
    const pages = await this.#targetState.createPagesSnapshot();

    // Skip DevTools window detection when collectors aren't initialized.
    // detectOpenDevToolsWindows() creates CDP sessions which leak automation
    // signals to anti-bot systems during navigation.
    if (this.#initializedCapabilities.has('devtools-ui')) {
      await this.detectOpenDevToolsWindows();
    }

    return pages;
  }

  async detectOpenDevToolsWindows() {
    this.logger('Detecting open DevTools windows');
    const pages = this.browserContext.pages();
    this.#pageToDevToolsPage = new Map<Page, Page>();
    for (const devToolsPage of pages) {
      if (devToolsPage.url().startsWith('devtools://')) {
        try {
          this.logger('Calling getTargetInfo for ' + devToolsPage.url());
          const session = await this.sessionProvider.getSession(devToolsPage);
          const data = await session.send('Target.getTargetInfo');
          const devtoolsPageTitle = data.targetInfo.title;
          const urlLike = extractUrlLikeFromDevToolsTitle(devtoolsPageTitle);
          if (!urlLike) {
            continue;
          }
          // TODO: lookup without a loop.
          for (const page of this.#targetState.getPages()) {
            if (urlsEqual(page.url(), urlLike)) {
              this.#pageToDevToolsPage.set(page, devToolsPage);
            }
          }
        } catch (error) {
          this.logger('Issue occurred while trying to find DevTools', error);
        }
      }
    }
  }

  getPages(): Page[] {
    return this.#targetState.getPages();
  }

  getDevToolsPage(page: Page): Page | undefined {
    return this.#pageToDevToolsPage.get(page);
  }

  async getDevToolsData(): Promise<DevToolsData> {
    try {
      this.logger('Getting DevTools UI data');
      const selectedPage = this.getSelectedPage();
      const devtoolsPage = this.getDevToolsPage(selectedPage);
      if (!devtoolsPage) {
        this.logger('No DevTools page detected');
        return {};
      }
      const {cdpRequestId, cdpBackendNodeId} = await devtoolsPage.evaluate(
        async () => {
          // @ts-expect-error no types
          const UI = await import('/bundled/ui/legacy/legacy.js');
          // @ts-expect-error no types
          const SDK = await import('/bundled/core/sdk/sdk.js');
          const request = UI.Context.Context.instance().flavor(
            SDK.NetworkRequest.NetworkRequest,
          );
          const node = UI.Context.Context.instance().flavor(
            SDK.DOMModel.DOMNode,
          );
          return {
            cdpRequestId: request?.requestId(),
            cdpBackendNodeId: node?.backendNodeId(),
          };
        },
      );
      return {cdpBackendNodeId, cdpRequestId};
    } catch (err) {
      this.logger('error getting devtools data', err);
    }
    return {};
  }

  async saveTemporaryFile(
    data: Uint8Array<ArrayBufferLike>,
    mimeType: 'image/png' | 'image/jpeg' | 'image/webp',
  ): Promise<{filename: string}> {
    try {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'js-reverse-mcp-'));

      const filename = path.join(
        dir,
        `screenshot.${getExtensionFromMimeType(mimeType)}`,
      );
      await fs.writeFile(filename, data, {mode: 0o600});
      return {filename};
    } catch (err) {
      this.logger(err);
      throw new Error('Could not save a screenshot to a file', {cause: err});
    }
  }
  async saveFile(
    data: Uint8Array<ArrayBufferLike>,
    filename: string,
    options: {confirmOverwrite?: boolean} = {},
  ): Promise<{filename: string}> {
    let filePath = path.resolve(filename);
    try {
      filePath = assertLocalFileWriteAllowed(filePath);
      const flags =
        fsConstants.O_WRONLY |
        fsConstants.O_CREAT |
        fsConstants.O_NOFOLLOW |
        fsConstants.O_NONBLOCK |
        (options.confirmOverwrite ? 0 : fsConstants.O_EXCL);
      const handle = await fs.open(filePath, flags, 0o600);
      try {
        if (!(await handle.stat()).isFile()) {
          throw new ToolError(
            'INVALID_ARGUMENT',
            `Local file output must target a regular file: ${filePath}`,
          );
        }
        await handle.chmod(0o600);
        if (options.confirmOverwrite) {
          await handle.truncate(0);
        }
        await handle.writeFile(data);
      } finally {
        await handle.close();
      }
      return {filename: filePath};
    } catch (err) {
      if (err instanceof ToolError) {
        throw err;
      }
      if (
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        err.code === 'EEXIST'
      ) {
        throw new ToolError(
          'CONFIRMATION_REQUIRED',
          `File already exists: ${filePath}. Pass confirmOverwrite=true to replace it.`,
          {cause: err},
        );
      }
      if (
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err.code === 'ELOOP' || err.code === 'EMLINK')
      ) {
        throw new ToolError(
          'PERMISSION_DENIED',
          `Refusing to write through a symbolic link: ${filePath}`,
          {cause: err},
        );
      }
      this.logger(err);
      throw new ToolError('IO_ERROR', 'Could not save file', {cause: err});
    }
  }

  getWaitForHelper(page: Page) {
    return WaitForHelper.create(page, this.sessionProvider);
  }

  async waitForEventsAfterAction(
    action: () => Promise<unknown>,
  ): Promise<void> {
    const page = this.getSelectedPage();
    const waitForHelper = await this.getWaitForHelper(page);
    return waitForHelper.waitForEventsAfterAction(
      action,
      () =>
        this.#debuggerContext.isEnabled() && this.#debuggerContext.isPaused(),
    );
  }

  getNetworkRequestStableId(request: HTTPRequest): number {
    return this.#networkCollector.getIdForResource(request);
  }

  /**
   * Get the initiator (call stack) for a network request.
   */
  getRequestInitiator(request: HTTPRequest): RequestInitiator | undefined {
    const page = this.getSelectedPage();
    return this.#networkCollector.getInitiator(page, request);
  }

  /**
   * Get the initiator by request ID.
   */
  getRequestInitiatorById(requestId: number): RequestInitiator | undefined {
    const page = this.getSelectedPage();
    const request = this.#networkCollector.getById(page, requestId);
    return this.#networkCollector.getInitiator(page, request);
  }

  /**
   * Get all WebSocket connections for the selected page.
   */
  getWebSocketConnections(includePreservedData?: boolean): WebSocketData[] {
    const page = this.getSelectedPage();
    return this.#webSocketCollector.getData(page, includePreservedData);
  }

  consumeWebSocketCaptureJustStarted(): boolean {
    const justStarted = this.#wsCaptureJustInitialized;
    this.#wsCaptureJustInitialized = false;
    return justStarted;
  }

  /**
   * Get a WebSocket connection by stable ID.
   */
  getWebSocketById(wsid: number): WebSocketData {
    const page = this.getSelectedPage();
    return this.#webSocketCollector.getById(page, wsid);
  }

  /**
   * Get stable ID for a WebSocket connection.
   */
  getWebSocketStableId(ws: WebSocketData): number {
    return this.#webSocketCollector.getIdForResource(ws);
  }

  /**
   * Cache traffic summary for a WebSocket connection.
   */
  cacheTrafficSummary(
    wsid: number,
    version: number,
    summary: TrafficSummary,
  ): void {
    const page = this.getSelectedPage();
    let cache = this.#trafficSummaryCache.get(page);
    if (!cache) {
      cache = new Map();
      this.#trafficSummaryCache.set(page, cache);
    }
    cache.delete(wsid);
    cache.set(wsid, {version, summary});
    while (cache.size > MAX_TRAFFIC_SUMMARY_CACHE_ENTRIES) {
      const oldestWsid = cache.keys().next().value;
      if (oldestWsid === undefined) {
        break;
      }
      cache.delete(oldestWsid);
    }
  }

  /**
   * Get cached traffic summary for a WebSocket connection.
   */
  getCachedTrafficSummary(
    wsid: number,
    version: number,
  ): TrafficSummary | undefined {
    const cache = this.#trafficSummaryCache.get(this.getSelectedPage());
    const entry = cache?.get(wsid);
    if (entry?.version !== version) {
      cache?.delete(wsid);
      return undefined;
    }
    return entry.summary;
  }
}
