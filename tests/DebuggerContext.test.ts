/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {DebuggerContext} from '../src/DebuggerContext.js';
import type {CDPSession} from '../src/third_party/index.js';

function createSession(
  promiseState: 'fulfilled' | 'pending' = 'fulfilled',
  options: {
    failEnableOnce?: boolean;
    objectPromiseResult?: boolean;
    failBreakpointRemoval?: boolean;
    failStepCommand?: boolean;
    failSearchFor?: string;
  } = {},
) {
  const handlers = new Map<string, Set<(payload: unknown) => void>>();
  const commands: Array<{method: string; params: unknown}> = [];
  const session = {
    on(event: string, listener: (payload: unknown) => void) {
      let listeners = handlers.get(event);
      if (!listeners) {
        listeners = new Set();
        handlers.set(event, listeners);
      }
      listeners.add(listener);
      return session;
    },
    off(event: string, listener: (payload: unknown) => void) {
      handlers.get(event)?.delete(listener);
      return session;
    },
    async send(method: string, params?: unknown) {
      commands.push({method, params});
      switch (method) {
        case 'Debugger.enable':
          if (options.failEnableOnce) {
            options.failEnableOnce = false;
            throw new Error('enable failed');
          }
          return {};
        case 'Debugger.evaluateOnCallFrame':
          return {
            result: {type: 'object', subtype: 'promise', objectId: 'promise-1'},
          };
        case 'Runtime.getProperties':
          if (
            (params as {objectId?: string} | undefined)?.objectId ===
            'result-object'
          ) {
            return {
              result: [
                {
                  name: 'answer',
                  enumerable: true,
                  value: {type: 'number', value: 44},
                },
              ],
            };
          }
          return {
            result: [],
            internalProperties: [
              {
                name: '[[PromiseState]]',
                value: {type: 'string', value: promiseState},
              },
              {
                name: '[[PromiseResult]]',
                value: options.objectPromiseResult
                  ? {
                      type: 'object',
                      subtype: 'object',
                      objectId: 'result-object',
                    }
                  : {type: 'string', value: 'settled-value'},
              },
            ],
          };
        case 'Debugger.searchInContent':
          if (
            options.failSearchFor &&
            (params as {scriptId: string}).scriptId === options.failSearchFor
          )
            throw new Error('CDP search failed');
          return {
            result: [{lineNumber: 0, lineContent: 'const inlineToken = true;'}],
          };
        case 'Debugger.setBreakpoint':
          return {
            breakpointId: `script-${commands.length}`,
            actualLocation: (params as {location: unknown}).location,
          };
        case 'Debugger.setBreakpointByUrl':
          return {
            breakpointId: `breakpoint-${commands.length}`,
            locations: [],
          };
        case 'Debugger.removeBreakpoint':
          if (options.failBreakpointRemoval) {
            throw new Error('remove failed');
          }
          return {};
        case 'Debugger.stepOver':
        case 'Debugger.stepInto':
        case 'Debugger.stepOut':
          if (options.failStepCommand) {
            throw new Error(`${method} failed`);
          }
          return {};
        default:
          return {};
      }
    },
    emit(event: string, payload: unknown) {
      for (const listener of handlers.get(event) ?? []) {
        listener(payload);
      }
    },
  };
  return {
    commands,
    handlers,
    session: session as unknown as CDPSession,
    emitPaused() {
      session.emit('Debugger.paused', {
        reason: 'other',
        hitBreakpoints: [],
        callFrames: [
          {
            callFrameId: 'frame-1',
            functionName: 'pausedFunction',
            location: {scriptId: '1', lineNumber: 0, columnNumber: 0},
            url: 'https://example.test/app.js',
            scopeChain: [],
            this: {type: 'undefined'},
          },
        ],
      });
    },
    emit: session.emit,
    emitScript(scriptId: string, url: string, frameId?: string) {
      session.emit('Debugger.scriptParsed', {
        executionContextAuxData: {frameId},
        scriptId,
        url,
        startLine: 0,
        startColumn: 0,
        endLine: 0,
        endColumn: 25,
        hash: `h-${scriptId}`,
      });
    },
  };
}

test('paused async evaluation unwraps an already-settled Promise', async () => {
  const fake = createSession('fulfilled');
  const context = new DebuggerContext();
  await context.enable(fake.session);
  fake.emitPaused();

  const result = await context.evaluateSettledPromiseOnCallFrame(
    'frame-1',
    '(async () => 42)()',
  );

  assert.equal(result.result.value, 'settled-value');
  assert.equal(result.settledPromise, true);
  assert.equal(
    fake.commands.some(command => command.method === 'Runtime.awaitPromise'),
    false,
  );
});

test('paused async evaluation rejects a Promise that needs page progress', async () => {
  const fake = createSession('pending');
  const context = new DebuggerContext();
  await context.enable(fake.session);
  fake.emitPaused();

  await assert.rejects(
    context.evaluateSettledPromiseOnCallFrame(
      'frame-1',
      '(async () => await fetch("/"))()',
    ),
    /cannot settle while execution remains paused/,
  );
  assert.equal(
    fake.commands.some(command => command.method === 'Runtime.awaitPromise'),
    false,
  );
});

test('materializes an already-settled object without resuming execution', async () => {
  const fake = createSession('fulfilled', {objectPromiseResult: true});
  const context = new DebuggerContext();
  await context.enable(fake.session);
  fake.emitPaused();

  const result = await context.evaluateSettledPromiseOnCallFrame(
    'frame-1',
    '(async () => ({answer: 44}))()',
  );
  assert.deepEqual(await context.materializeRemoteObject(result.result), {
    answer: 44,
  });
  assert.equal(
    fake.commands.some(command => command.method === 'Runtime.awaitPromise'),
    false,
  );
});

test('disable detaches debugger lifecycle listeners', async () => {
  const fake = createSession();
  const context = new DebuggerContext();
  await context.enable(fake.session);
  await context.disable();

  assert.equal(fake.handlers.get('Debugger.paused')?.size, 0);
  assert.equal(fake.handlers.get('Debugger.resumed')?.size, 0);
  assert.ok(
    fake.commands.some(command => command.method === 'Debugger.disable'),
  );
});

test('failed enable rolls back listeners and can be retried', async () => {
  const fake = createSession('fulfilled', {failEnableOnce: true});
  const context = new DebuggerContext();

  await assert.rejects(context.enable(fake.session), /enable failed/);
  assert.equal(context.isEnabled(), false);
  assert.equal(context.getClient(), null);
  assert.equal(fake.handlers.get('Debugger.scriptParsed')?.size, 0);
  assert.equal(fake.handlers.get('Debugger.paused')?.size, 0);
  assert.equal(fake.handlers.get('Debugger.resumed')?.size, 0);

  await context.enable(fake.session);
  assert.equal(context.isEnabled(), true);
  assert.equal(fake.handlers.get('Debugger.scriptParsed')?.size, 1);
  assert.equal(fake.handlers.get('Debugger.paused')?.size, 1);
  assert.equal(fake.handlers.get('Debugger.resumed')?.size, 1);
});

test('reinitialization can preserve and restore code and XHR breakpoints', async () => {
  const fake = createSession();
  const context = new DebuggerContext();
  await context.enable(fake.session);
  await context.setBreakpoint('https://example.test/app.js', 4);
  await context.setXHRBreakpoint('/api/');
  await context.setEventListenerBreakpoint('click');
  const definitions = context.getBreakpoints();

  await context.disable({preserveBreakpoints: true});
  assert.equal(context.getBreakpoints().length, 1);
  assert.deepEqual(context.getXHRBreakpoints(), ['/api/']);
  assert.deepEqual(context.getEventListenerBreakpoints(), [
    {eventName: 'click'},
  ]);
  for (const method of [
    'DOMDebugger.removeXHRBreakpoint',
    'DOMDebugger.removeEventListenerBreakpoint',
  ]) {
    assert.ok(fake.commands.some(command => command.method === method));
  }

  await context.enable(fake.session);
  await context.restoreBreakpoints(definitions);
  await context.restoreXHRBreakpoints();
  assert.equal(context.getBreakpoints().length, 1);
  assert.ok(
    fake.commands.filter(
      command => command.method === 'Debugger.setBreakpointByUrl',
    ).length >= 2,
  );
  assert.ok(
    fake.commands.filter(
      command => command.method === 'DOMDebugger.setXHRBreakpoint',
    ).length >= 2,
  );

  await context.disable();
  assert.equal(context.getBreakpoints().length, 0);
  assert.equal(context.getXHRBreakpoints().length, 0);
});

test('removeAllBreakpoints reports partial failures honestly', async () => {
  const fake = createSession('fulfilled', {failBreakpointRemoval: true});
  const context = new DebuggerContext();
  await context.enable(fake.session);
  const breakpoint = await context.setBreakpoint(
    'https://example.test/app.js',
    4,
  );
  await context.setXHRBreakpoint('/api/');

  assert.deepEqual(await context.removeAllBreakpoints(), {
    removedCode: 0,
    removedXHR: 1,
    removedEvent: 0,
    removedDOM: 0,
    resetExceptions: false,
    failedCode: [breakpoint.breakpointId],
    failedXHR: [],
    failedEvent: [],
    failedDOM: [],
  });
  assert.equal(context.getBreakpoints().length, 1);
  assert.equal(context.getXHRBreakpoints().length, 0);
});

test('source search pre-filters scripts by urlFilter before sending CDP searchInContent', async () => {
  const fake = createSession();
  const context = new DebuggerContext();
  await context.enable(fake.session);

  fake.emitScript('a', 'http://localhost/1.JS');
  fake.emitScript('b', 'http://localhost/2.js');
  fake.emitScript('inline-script', '');

  const filtered = await context.searchInScripts('inlineToken', {
    urlFilter: '/1.js',
  });
  const filteredCalls = fake.commands.filter(
    command => command.method === 'Debugger.searchInContent',
  );
  assert.equal(filteredCalls.length, 1);
  assert.equal(filtered.matches.length, 1);
  assert.equal(filtered.matches[0].url, 'http://localhost/1.JS');

  fake.commands.length = 0;
  const unfiltered = await context.searchInScripts('inlineToken');
  const unfilteredCalls = fake.commands.filter(
    command => command.method === 'Debugger.searchInContent',
  );
  assert.equal(unfilteredCalls.length, 3);
  assert.equal(unfiltered.matches.length, 3);
  assert.deepEqual(
    unfiltered.matches.find(m => m.scriptId === 'inline-script'),
    {
      scriptId: 'inline-script',
      url: '',
      lineNumber: 0,
      lineContent: 'const inlineToken = true;',
    },
  );
  assert.equal(unfiltered.searchedScripts, 3);
  assert.equal(unfiltered.failedScripts, 0);
});

test('searchInScripts distinguishes searchedScripts, failedScripts, and user-filtered scripts', async () => {
  const fake = createSession('fulfilled', {failSearchFor: 's-fail'});
  const context = new DebuggerContext();
  await context.enable(fake.session);
  fake.emitScript('s-ok', 'https://example.test/app.js');
  fake.emitScript('s-fail', 'https://example.test/app-fail.js');
  fake.emitScript('s-excluded', 'https://other.test/vendor.js');

  const partial = await context.searchInScripts('needle', {urlFilter: 'app'});
  assert.equal(partial.searchedScripts, 1);
  assert.equal(partial.failedScripts, 1);
  assert.deepEqual(
    partial.matches.map(m => m.scriptId),
    ['s-ok'],
  );

  const allFailed = await context.searchInScripts('needle', {
    urlFilter: 'app-fail',
  });
  assert.equal(allFailed.searchedScripts, 0);
  assert.equal(allFailed.failedScripts, 1);
});

test('step send failure cleans up pause listeners without leaving dangling waiters', async () => {
  for (const method of ['stepOver', 'stepInto', 'stepOut'] as const) {
    const fake = createSession('fulfilled', {failStepCommand: true});
    const context = new DebuggerContext();
    await context.enable(fake.session);
    fake.emitPaused();

    assert.equal(fake.handlers.get('Debugger.paused')?.size, 1);
    await assert.rejects(() => context[method](), /failed/);
    assert.equal(
      fake.handlers.get('Debugger.paused')?.size,
      1,
      `${method} must remove its temporary paused listener on send failure`,
    );

    await context.disable();
    assert.equal(fake.handlers.get('Debugger.paused')?.size, 0);
  }
});

test('document commits retire only the replaced frame scripts and scriptId breakpoints', async () => {
  const fake = createSession();
  const context = new DebuggerContext();
  await context.enable(fake.session);
  const url = 'https://example.test/shared.js';
  fake.emitScript('1', url, 'main');
  fake.emitScript('2', url, 'child');
  await context.setBreakpointByScriptId('1', 0);
  await context.setBreakpointByScriptId('2', 0);
  fake.emit('Page.navigatedWithinDocument', {frameId: 'child'});
  assert.equal(context.getBreakpoints().length, 2);
  fake.emit('Page.frameNavigated', {frame: {id: 'child', parentId: 'main'}});
  assert.deepEqual(
    context.getScriptsByUrl(url).map(s => s.scriptId),
    ['1'],
  );
  assert.deepEqual(
    context.getBreakpoints().map(bp => bp.scriptId),
    ['1'],
  );
  await assert.rejects(context.getScriptSource('2'), {code: 'NOT_FOUND'});
  await assert.rejects(context.setBreakpointByScriptId('2', 0), {
    code: 'NOT_FOUND',
  });
  fake.emitScript('3', url, 'child');
  fake.emit('Page.frameDetached', {frameId: 'child'});
  assert.deepEqual(
    context.getScripts().map(s => s.scriptId),
    ['1'],
  );
  fake.emit('Page.frameNavigated', {frame: {id: 'main'}});
  assert.deepEqual(context.getScripts(), []);
  assert.deepEqual(context.getBreakpoints(), []);
  await context.disable();
  assert.equal(fake.handlers.get('Page.frameNavigated')?.size, 0);
});

test('resume acknowledges running before the event and preserves a newer pause', async () => {
  const fake = createSession();
  const context = new DebuggerContext();
  await context.enable(fake.session);
  fake.emitPaused();
  await context.resume();
  assert.equal(context.isPaused(), false);
  fake.emitPaused();
  const pending = context.resume();
  fake.emit('Debugger.resumed', {});
  fake.emitPaused();
  await pending;
  assert.equal(context.isPaused(), true);
});

test('missing script URLs return a non-retryable NOT_FOUND', async () => {
  const context = new DebuggerContext();
  await context.enable(createSession().session);
  await assert.rejects(context.getScriptSourceByUrl('missing.js'), {
    code: 'NOT_FOUND',
    retryable: false,
  });
  await context.disable();
});
