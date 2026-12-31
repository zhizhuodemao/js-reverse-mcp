/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {test} from 'node:test';

import {BackgroundPages} from '../src/BackgroundPages.js';
import type {BrowserContext} from '../src/third_party/index.js';

function tab(targetId: string) {
  return {targetId, url: () => 'about:blank', isClosed: () => false};
}

function fixture(contextIds = ['private']) {
  const tabs: Array<ReturnType<typeof tab>> = [];
  const events = new EventEmitter();
  const created: Array<Record<string, unknown>> = [];
  const closed: string[] = [];
  let detached = 0;
  const session = {
    send: async (method: string, params: Record<string, unknown>) => {
      if (method === 'Target.getBrowserContexts')
        return {browserContextIds: contextIds};
      if (method === 'Target.closeTarget') {
        closed.push(String(params.targetId));
        return;
      }
      assert.equal(method, 'Target.createTarget');
      created.push(params);
      const targetId = 'mcp-' + created.length;
      events.emit('create', tab(targetId));
      return {targetId};
    },
    detach: async () => {
      detached++;
    },
  };
  const context = Object.assign(events, {
    browser: () => ({newBrowserCDPSession: async () => session}),
    pages: () => tabs,
    newCDPSession: async (page: ReturnType<typeof tab>) => {
      if (page.targetId === 'unavailable') throw Error('Popup closed');
      return {
        send: async () => ({targetInfo: {targetId: page.targetId}}),
        detach: session.detach,
      };
    },
  });
  return {
    tabs,
    events,
    created,
    closed,
    detached: () => detached,
    pages: new BackgroundPages(context as unknown as BrowserContext),
  };
}

test('isolated startup minimizes once and reuses only its own blank page', async () => {
  const {pages, events, tabs, created, detached} = fixture();
  // Both events occur before Target.createTarget resolves.
  events.on('create', page => tabs.push(page));
  await pages.initializeWindow(true);
  assert.equal(await pages.newPage(), tabs[0]);
  assert.equal(await pages.newPage(), tabs[1]);
  const options = {
    url: 'about:blank',
    background: true,
    focus: false,
    browserContextId: 'private',
  };
  assert.deepEqual(created, [
    {...options, newWindow: true, windowState: 'minimized'},
    options,
  ]);
  assert.equal(detached(), 4);
  assert.equal(events.listenerCount('page'), 0);
});

test('background creation matches a late target despite concurrent popups', async () => {
  const {pages, tabs, events, created, closed} = fixture();
  tabs.push(tab('external'));
  events.once('create', page => {
    tabs.push(tab('unavailable'), tab('popup'));
    setImmediate(() => {
      tabs.push(page);
      events.emit('page', page);
    });
  });
  assert.equal(await pages.newPage(), tabs[3]);
  assert.equal(created[0].newWindow, undefined);
  assert.equal(created[0].background, true);
  assert.deepEqual(closed, []);
  assert.equal(events.listenerCount('close'), 0);
});

test('cancelling a pending tab ignores late page events and cleans up only that target', async () => {
  const {pages, tabs, events, closed, detached} = fixture();
  const controller = new AbortController();
  tabs.push(tab('external'));
  const pending = pages.newPage(controller.signal);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(events.listenerCount('page'), 1);
  controller.abort(new Error('cancelled while waiting'));
  await assert.rejects(pending, /cancelled while waiting/);
  assert.equal(events.emit('page', tab('mcp-1')), false);
  assert.equal(events.listenerCount('close'), 0);
  assert.deepEqual(closed, ['mcp-1']);
  assert.equal(detached(), 1);
});

test('cancellation before createTarget replies closes the late target', async () => {
  const {pages, events, closed} = fixture();
  const controller = new AbortController();
  events.once('create', () => controller.abort());
  await assert.rejects(pages.newPage(controller.signal), {name: 'AbortError'});
  assert.deepEqual(closed, ['mcp-1']);
  assert.equal(events.listenerCount('page'), 0);
});

test('ambiguous private contexts never fall back to the default profile', async () => {
  const {pages, created, detached} = fixture(['a', 'b']);
  await assert.rejects(pages.initializeWindow(true), /isolated Chrome context/);
  assert.deepEqual(created, []);
  assert.equal(detached(), 1);
});

test('context shutdown cleans up only the target created by this request', async () => {
  const {pages, tabs, events, closed} = fixture();
  tabs.push(tab('external'));
  events.once('create', () => setImmediate(() => events.emit('close')));
  await assert.rejects(pages.newPage(), /Browser context closed/);
  assert.deepEqual(closed, ['mcp-1']);
  assert.equal(events.listenerCount('page'), 0);
  assert.equal(events.listenerCount('close'), 0);
});
