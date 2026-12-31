/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import path from 'node:path';
import {test} from 'node:test';

import {backgroundPersistentArgs, closeBrowserResult} from '../src/browser.js';
import type {BrowserResult} from '../src/browser.js';
import {SingleFlight} from '../src/SingleFlight.js';

test('background persistent launch keeps the Patchright default switches', () => {
  const args = backgroundPersistentArgs(['--test-type'], 'profile');
  for (const flag of [
    '--disable-blink-features=AutomationControlled',
    '--use-mock-keychain',
    '--password-store=basic',
    '--force-color-profile=srgb',
    '--disable-renderer-backgrounding',
  ]) {
    assert.ok(args.includes(flag), flag);
  }
  assert.ok(args.some(arg => arg.startsWith('--disable-features=')));
  assert.ok(!args.includes('about:blank'));
  assert.deepEqual(args.slice(-4), [
    '--test-type',
    `--user-data-dir=${path.resolve('profile')}`,
    '--remote-debugging-pipe',
    '--no-startup-window',
  ]);
});

test('Patchright default switches match the installed Patchright', () => {
  const require = createRequire(import.meta.url);
  const {version} = require('@zhizhuodemao/patchright/package.json');
  assert.equal(
    version,
    '1.61.1-mcp.3',
    'Re-sync patchrightDefaultSwitches in src/browser.ts with chromiumSwitches in patchright-core, then update this version.',
  );
});

test('SingleFlight deduplicates a concurrent browser start', async () => {
  const flight = new SingleFlight<number>();
  const deferred = Promise.withResolvers<number>();
  let starts = 0;
  const start = () => {
    starts++;
    return deferred.promise;
  };

  const first = flight.run(start);
  const second = flight.run(start);
  assert.equal(starts, 1);
  assert.equal(first, second);

  deferred.resolve(42);
  assert.deepEqual(await Promise.all([first, second]), [42, 42]);
});

test('SingleFlight clears a failed start so a later call can retry', async () => {
  const flight = new SingleFlight<number>();
  let starts = 0;
  await assert.rejects(
    flight.run(async () => {
      starts++;
      throw new Error('start failed');
    }),
    /start failed/,
  );

  const result = await flight.run(async () => {
    starts++;
    return 7;
  });
  assert.equal(result, 7);
  assert.equal(starts, 2);
});

test('closing an external CDP result only disconnects its transport', async () => {
  const calls: string[] = [];
  const browser = {
    close: async () => {
      calls.push('browser.close');
    },
    newBrowserCDPSession: async () => {
      calls.push('newBrowserCDPSession');
      throw new Error('must not send Browser.close');
    },
  };
  const context = {
    close: async () => {
      calls.push('context.close');
    },
  };

  await closeBrowserResult(
    {
      browser,
      context,
      closeMode: 'connected-cdp',
    } as unknown as BrowserResult,
    'test shutdown',
  );

  assert.deepEqual(calls, ['browser.close']);
});

test('closing a launched browser closes its owned context and browser', async () => {
  const calls: string[] = [];
  await closeBrowserResult(
    {
      browser: {close: async () => calls.push('browser.close')},
      context: {close: async () => calls.push('context.close')},
      closeMode: 'launched',
    } as unknown as BrowserResult,
    'test shutdown',
  );
  assert.deepEqual(calls, ['context.close', 'browser.close']);
});

test('closing a persistent launch closes only its owned context', async () => {
  const calls: string[] = [];
  await closeBrowserResult(
    {
      browser: undefined,
      context: {close: async () => calls.push('context.close')},
      closeMode: 'persistent-context',
    } as unknown as BrowserResult,
    'test shutdown',
  );
  assert.deepEqual(calls, ['context.close']);
});
