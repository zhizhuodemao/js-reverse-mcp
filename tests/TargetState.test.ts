/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {test} from 'node:test';

import {DebuggerContext} from '../src/DebuggerContext.js';
import {TargetState} from '../src/TargetState.js';
import type {
  BrowserContext,
  CDPSession,
  Debugger,
  Frame,
  Page,
} from '../src/third_party/index.js';

function createFakeCdpSession(name: string) {
  const emitter = new EventEmitter();
  const methods: string[] = [];
  const session = {
    name,
    on: (event: string, listener: (...args: unknown[]) => void) => {
      emitter.on(event, listener);
    },
    off: (event: string, listener: (...args: unknown[]) => void) => {
      emitter.off(event, listener);
    },
    send: async (method: string) => {
      methods.push(method);
      return {};
    },
    detach: async () => undefined,
  } as unknown as CDPSession;
  return {session, methods, emitter};
}

function createFakeFrame(url: string, opts: {detached?: boolean} = {}) {
  let detached = opts.detached ?? false;
  const frame = {
    url: () => url,
    name: () => '',
    isDetached: () => detached,
  } as unknown as Frame;
  return {
    frame,
    detach: () => {
      detached = true;
    },
  };
}

function createFakePage(url: string, childFrames: Frame[] = []) {
  const emitter = new EventEmitter();
  const main = createFakeFrame(url).frame;
  const frames = [main, ...childFrames];
  const page = {
    url: () => url,
    isClosed: () => false,
    mainFrame: () => main,
    frames: () => frames,
    setDefaultTimeout: () => undefined,
    setDefaultNavigationTimeout: () => undefined,
    on: (event: string, listener: (...args: unknown[]) => void) => {
      emitter.on(event, listener);
    },
    off: (event: string, listener: (...args: unknown[]) => void) => {
      emitter.off(event, listener);
    },
    close: async () => undefined,
  } as unknown as Page;
  return {page, main, frames, emitter};
}

test('TargetState attaches lazy debugger to pre-selected cross-origin iframe on first activation', async () => {
  const oopif = createFakeFrame('http://localhost:8080/oopif');
  const {page} = createFakePage('http://127.0.0.1:8080/host', [oopif.frame]);
  const mainCdp = createFakeCdpSession('main');
  const oopifCdp = createFakeCdpSession('oopif');

  const debuggerContext = new DebuggerContext();
  const targetState = new TargetState({
    browserContext: {pages: () => [page]} as unknown as BrowserContext,
    sessionProvider: {
      getSession: async (target: Page | Frame) =>
        target === oopif.frame ? oopifCdp.session : mainCdp.session,
    } as never,
    debuggerContext,
    logger: (() => undefined) as unknown as Debugger,
  });

  await targetState.createPagesSnapshot();
  // Select OOPIF BEFORE debugger is enabled: must remain lazy (no Debugger.enable).
  await targetState.selectFrame(oopif.frame);
  assert.equal(debuggerContext.isEnabled(), false);
  assert.equal(mainCdp.methods.length, 0);
  assert.equal(oopifCdp.methods.length, 0);

  // First debugger activation must attach directly to the OOPIF session.
  await targetState.ensureDebuggerAttached();
  assert.equal(debuggerContext.isEnabled(), true);
  assert.ok(oopifCdp.methods.includes('Debugger.enable'));
  assert.equal(mainCdp.methods.includes('Debugger.enable'), false);
});

test('TargetState invalidates detached selected frame instead of silently redirecting to main', async () => {
  const oopif = createFakeFrame('http://localhost:8080/oopif');
  const {page, main, frames, emitter} = createFakePage(
    'http://127.0.0.1:8080/host',
    [oopif.frame],
  );
  const mainCdp = createFakeCdpSession('main');
  const oopifCdp = createFakeCdpSession('oopif');

  const debuggerContext = new DebuggerContext();
  const targetState = new TargetState({
    browserContext: {pages: () => [page]} as unknown as BrowserContext,
    sessionProvider: {
      getSession: async (target: Page | Frame) =>
        target === oopif.frame ? oopifCdp.session : mainCdp.session,
    } as never,
    debuggerContext,
    logger: (() => undefined) as unknown as Debugger,
  });

  await targetState.createPagesSnapshot();
  await targetState.selectFrame(oopif.frame);
  await targetState.ensureDebuggerAttached();
  assert.equal(targetState.getSelectedFrame(), oopif.frame);

  // Simulate async iframe removal by page JS.
  oopif.detach();
  frames.splice(1, 1);
  emitter.emit('framedetached', oopif.frame);

  assert.throws(
    () => targetState.getSelectedFrame(),
    (error: unknown) =>
      error instanceof Error &&
      'code' in error &&
      (error as {code: string}).code === 'CONFLICT',
  );
  await assert.rejects(
    targetState.ensureDebuggerAttached(),
    (error: unknown) =>
      error instanceof Error &&
      'code' in error &&
      (error as {code: string}).code === 'CONFLICT',
  );
  assert.equal(targetState.getSelectedFrameIfLive(), undefined);

  // Explicit recovery restores main frame and re-attaches debugger.
  await targetState.resetSelectedFrame();
  assert.equal(targetState.getSelectedFrame(), main);
  assert.ok(oopifCdp.methods.includes('Debugger.disable'));
  assert.ok(mainCdp.methods.includes('Debugger.enable'));
});

test('TargetState resyncs debugger after page-initiated top-level navigation', async () => {
  let currentUrl = 'http://127.0.0.1:8080/page1';
  const emitter = new EventEmitter();
  const main = {
    url: () => currentUrl,
    name: () => '',
    isDetached: () => false,
  } as unknown as Frame;
  const page = {
    url: () => currentUrl,
    isClosed: () => false,
    mainFrame: () => main,
    frames: () => [main],
    setDefaultTimeout: () => undefined,
    setDefaultNavigationTimeout: () => undefined,
    on: (event: string, listener: (...args: unknown[]) => void) => {
      emitter.on(event, listener);
    },
    off: (event: string, listener: (...args: unknown[]) => void) => {
      emitter.off(event, listener);
    },
    close: async () => undefined,
  } as unknown as Page;
  const mainCdp = createFakeCdpSession('main');
  const debuggerContext = new DebuggerContext();
  const targetState = new TargetState({
    browserContext: {pages: () => [page]} as unknown as BrowserContext,
    sessionProvider: {
      getSession: async () => mainCdp.session,
    } as never,
    debuggerContext,
    logger: (() => undefined) as unknown as Debugger,
  });

  await targetState.createPagesSnapshot();
  await targetState.ensureDebuggerAttached();
  const enablesBefore = mainCdp.methods.filter(
    m => m === 'Debugger.enable',
  ).length;

  // SPA history.pushState fires framenavigated without domcontentloaded: must
  // NOT resync debugger or wipe DOM breakpoints.
  currentUrl = 'http://127.0.0.1:8080/spa-route';
  emitter.emit('framenavigated', main);
  await targetState.ensureDebuggerAttached();
  assert.equal(
    mainCdp.methods.filter(m => m === 'Debugger.enable').length,
    enablesBefore,
  );

  // Genuine full-document navigation fires domcontentloaded: must resync
  // debugger scripts on next attach.
  currentUrl = 'http://127.0.0.1:8080/page2';
  emitter.emit('domcontentloaded');

  // Next debugger ensure must resync scripts from the new document.
  await targetState.ensureDebuggerAttached();
  const enablesAfter = mainCdp.methods.filter(
    m => m === 'Debugger.enable',
  ).length;
  assert.equal(enablesAfter, enablesBefore + 1);
});

test('TargetState prepareForNavigation switches OOPIF debugger to main page without disabling same-origin sessions', async () => {
  const sameOrigin = createFakeFrame('http://127.0.0.1:8080/frame');
  const oopif = createFakeFrame('http://localhost:8080/oopif');
  const {page, main} = createFakePage('http://127.0.0.1:8080/host', [
    sameOrigin.frame,
    oopif.frame,
  ]);
  const mainCdp = createFakeCdpSession('main');
  const oopifCdp = createFakeCdpSession('oopif');

  const debuggerContext = new DebuggerContext();
  const targetState = new TargetState({
    browserContext: {pages: () => [page]} as unknown as BrowserContext,
    sessionProvider: {
      invalidate: () => undefined,
      getSession: async (target: Page | Frame) => {
        if (target === oopif.frame) return oopifCdp.session;
        if (target === sameOrigin.frame) {
          throw new Error('No independent CDP target for same-origin iframe');
        }
        return mainCdp.session;
      },
    } as never,
    debuggerContext,
    logger: (() => undefined) as unknown as Debugger,
  });

  await targetState.createPagesSnapshot();
  await targetState.ensureDebuggerAttached();
  const disablesBeforeSameOrigin = mainCdp.methods.filter(
    m => m === 'Debugger.disable',
  ).length;

  // Same-origin iframe shares the page CDP session: prepareForNavigation must
  // reset selected frame WITHOUT sending Debugger.disable.
  await targetState.selectFrame(sameOrigin.frame);
  assert.equal(targetState.getSelectedFrame(), sameOrigin.frame);
  await targetState.prepareForNavigation();
  assert.equal(targetState.getSelectedFrame(), main);
  assert.equal(
    mainCdp.methods.filter(m => m === 'Debugger.disable').length,
    disablesBeforeSameOrigin,
  );

  // Cross-origin OOPIF uses a distinct session: prepareForNavigation must
  // switch debugger back to main page session before navigation starts.
  await targetState.selectFrame(oopif.frame);
  assert.ok(oopifCdp.methods.includes('Debugger.enable'));
  await targetState.prepareForNavigation();
  assert.equal(targetState.getSelectedFrame(), main);
  assert.ok(oopifCdp.methods.includes('Debugger.disable'));
});
