/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  readPagesSnapshot,
  renderPagesSnapshot,
  type PagesSnapshotContext,
} from '../../src/domains/pages/renderPagesSnapshot.js';
import type {Frame, Page} from '../../src/third_party/index.js';

test('readPagesSnapshot handles empty page list without touching selected page', async () => {
  const ctx: PagesSnapshotContext = {
    createPagesSnapshot: async () => [],
    getPages: () => [],
    isPageSelected: () => false,
    getSelectedFrame: () => {
      throw new Error('should not be called when no pages exist');
    },
    getSelectedPage: () => {
      throw new Error('should not be called when no pages exist');
    },
  };

  const snapshot = await readPagesSnapshot(ctx);
  const rendered = renderPagesSnapshot(snapshot);
  assert.deepEqual(rendered.data.pages, []);
  assert.match(rendered.lines.join('\n'), /Showing 0 of 0/);
});

test('renderPagesSnapshot includes non-main selected frame info in text and structured output', async () => {
  const mainFrame = {url: () => 'https://example.test/', name: () => ''};
  const childFrame = {
    url: () => 'https://example.test/child',
    name: () => 'widget',
  };
  const page = {
    url: () => 'https://example.test/',
    mainFrame: () => mainFrame,
  } as unknown as Page;

  const ctx: PagesSnapshotContext = {
    createPagesSnapshot: async () => [page],
    getPages: () => [page],
    isPageSelected: candidate => candidate === page,
    getSelectedPage: () => page,
    getSelectedFrame: () => childFrame as unknown as Frame,
  };

  const snapshot = await readPagesSnapshot(ctx);
  const rendered = renderPagesSnapshot(snapshot);
  const text = rendered.lines.join('\n');
  assert.match(text, /0: https:\/\/example\.test\/ \[selected\]/);
  assert.match(text, /## Selected Frame/);
  assert.match(text, /https:\/\/example\.test\/child name="widget"/);
  assert.deepEqual(rendered.data.pages, [
    {pageIdx: 0, url: 'https://example.test/', selected: true},
  ]);
  assert.deepEqual(rendered.data.selectedFrame, {
    url: 'https://example.test/child',
    name: 'widget',
  });
});
