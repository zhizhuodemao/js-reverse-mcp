/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {parseArguments} from '../src/cli.js';

function parse(...flags: string[]) {
  return parseArguments('test', ['node', 'js-reverse-mcp', ...flags]);
}

test('named persistent session works with default isolated=false', () => {
  const args = parse('--session', 'work');
  assert.equal(args.session, 'work');
  assert.equal(args.isolated, false);
});

test('named persistent session supports tab restoration', () => {
  const args = parse('--session', 'work', '--restore-session');
  assert.equal(args.session, 'work');
  assert.equal(args.restoreSession, true);
  assert.equal(args.isolated, false);
});

test('explicit profile works without an isolated-mode conflict', () => {
  const args = parse('--profile', './chrome-work');
  assert.equal(args.profile, './chrome-work');
  assert.equal(args.isolated, false);
});

test('temporary isolated browser still works', () => {
  const args = parse('--isolated');
  assert.equal(args.isolated, true);
  assert.equal(args.session, undefined);
});
