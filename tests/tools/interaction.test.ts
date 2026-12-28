/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {executeTool} from '../../src/executeTool.js';
import {Mutex} from '../../src/Mutex.js';
import {zod} from '../../src/third_party/index.js';
import {ToolError} from '../../src/ToolError.js';
import {
  clickElement,
  fillElement,
  pressKey,
} from '../../src/tools/interaction.js';
import type {ToolDefinition} from '../../src/tools/ToolDefinition.js';

const noopRes = {
  appendResponseLine: () => undefined,
  setStructuredContent: () => undefined,
} as never;

test('fill_element rejects empty value with clear=false and rejects non-editable elements', async () => {
  const schema = zod.object(fillElement.schema);

  await assert.rejects(
    fillElement.handler(
      {params: schema.parse({selector: '#q', value: '', clear: false})},
      noopRes,
      {} as never,
    ),
    (error: unknown) =>
      error instanceof ToolError && error.code === 'INVALID_ARGUMENT',
  );

  let disposed = 0;
  const ctx = {
    getSelectedFrame: () => ({
      locator: () => ({
        elementHandles: async () => [
          {
            isVisible: async () => true,
            isEditable: async () => false,
            evaluate: async () => ({
              tagName: 'div',
              id: 'readonly',
              role: null,
              text: '',
              ariaLabel: null,
            }),
            dispose: async () => {
              disposed++;
            },
          },
        ],
      }),
    }),
  } as never;

  await assert.rejects(
    fillElement.handler(
      {params: schema.parse({selector: '#readonly', value: 'hello'})},
      noopRes,
      ctx,
    ),
    (error: unknown) =>
      error instanceof ToolError && error.code === 'PRECONDITION_FAILED',
  );
  assert.equal(disposed, 1);
});

test('press_key rejects index without selector and dispatches page keyboard when selector omitted', async () => {
  const schema = zod.object(pressKey.schema);

  await assert.rejects(
    pressKey.handler(
      {params: schema.parse({key: 'Enter', index: 0})},
      noopRes,
      {} as never,
    ),
    (error: unknown) =>
      error instanceof ToolError && error.code === 'INVALID_ARGUMENT',
  );

  const pressed: string[] = [];
  let structured: Record<string, unknown> = {};
  await pressKey.handler(
    {params: schema.parse({key: 'Escape'})},
    {
      appendResponseLine: () => undefined,
      setStructuredContent: (val: Record<string, unknown>) => {
        structured = val;
      },
    } as never,
    {
      getSelectedPage: () => ({
        keyboard: {
          press: async (k: string) => {
            pressed.push(k);
          },
        },
      }),
    } as never,
  );
  assert.deepEqual(pressed, ['Escape']);
  assert.deepEqual(structured, {action: 'press_key', key: 'Escape'});
});

test('click_element does not dispatch click when timeout fires during lookup', async () => {
  let clicks = 0;
  let disposed = 0;
  const ctx = {
    getSelectedPage: () => ({url: () => 'https://example.test/'}),
    ensureCapabilities: async () => undefined,
    getSelectedFrame: () => ({
      locator: () => ({
        elementHandles: async () => {
          await new Promise(resolve => setTimeout(resolve, 80));
          return [
            {
              isVisible: async () => true,
              evaluate: async () => ({
                tagName: 'button',
                id: 'submit',
                role: null,
                text: 'Submit',
                ariaLabel: null,
              }),
              click: async () => {
                clicks++;
              },
              dispose: async () => {
                disposed++;
              },
            },
          ];
        },
      }),
    }),
  } as never;

  const result = await executeTool(
    clickElement as unknown as ToolDefinition,
    {selector: '#submit', button: 'left'},
    {
      mutex: new Mutex(),
      getContext: async () => ctx,
      defaultTimeoutMs: 20,
    },
  );

  assert.equal(clicks, 0, 'click must never execute after timeout');
  assert.equal(disposed, 1, 'element handle must still be disposed');
  assert.equal(result.isError, true);
  const error = (
    result.structuredContent as {
      error: {code: string; message: string; retryable: boolean};
    }
  ).error;
  assert.equal(error.code, 'TIMEOUT');
  assert.match(error.message, /no action was performed/i);
});

test('click_element marks timeout after click dispatch as non-retryable with unknown side-effect warning', async () => {
  let clicks = 0;
  const ctx = {
    getSelectedPage: () => ({url: () => 'https://example.test/'}),
    ensureCapabilities: async () => undefined,
    getSelectedFrame: () => ({
      locator: () => ({
        elementHandles: async () => [
          {
            isVisible: async () => true,
            evaluate: async () => ({
              tagName: 'button',
              id: 'submit',
              role: null,
              text: 'Submit',
              ariaLabel: null,
            }),
            click: async () => {
              clicks++;
              await new Promise(resolve => setTimeout(resolve, 80));
            },
            dispose: async () => undefined,
          },
        ],
      }),
    }),
  } as never;

  const result = await executeTool(
    clickElement as unknown as ToolDefinition,
    {selector: '#submit', button: 'left'},
    {
      mutex: new Mutex(),
      getContext: async () => ctx,
      defaultTimeoutMs: 20,
    },
  );

  assert.equal(clicks, 1);
  assert.equal(result.isError, true);
  const error = (
    result.structuredContent as {
      error: {code: string; message: string; retryable: boolean};
    }
  ).error;
  assert.equal(error.code, 'TIMEOUT');
  assert.equal(error.retryable, false);
  assert.match(error.message, /Side effects may have already occurred/i);
});

test('click_element validates mutual exclusion between selector and (x, y) coordinates', async () => {
  const schema = zod.object(clickElement.schema);

  // Neither selector nor coordinates
  await assert.rejects(
    clickElement.handler({params: schema.parse({})}, noopRes, {} as never),
    (error: unknown) =>
      error instanceof ToolError && error.code === 'INVALID_ARGUMENT',
  );

  // Both selector and coordinates
  await assert.rejects(
    clickElement.handler(
      {params: schema.parse({selector: '#btn', x: 10, y: 20})},
      noopRes,
      {} as never,
    ),
    (error: unknown) =>
      error instanceof ToolError && error.code === 'INVALID_ARGUMENT',
  );

  // Only x without y
  await assert.rejects(
    clickElement.handler(
      {params: schema.parse({x: 10})},
      noopRes,
      {} as never,
    ),
    (error: unknown) =>
      error instanceof ToolError && error.code === 'INVALID_ARGUMENT',
  );

  // index with coordinates
  await assert.rejects(
    clickElement.handler(
      {params: schema.parse({x: 10, y: 20, index: 0})},
      noopRes,
      {} as never,
    ),
    (error: unknown) =>
      error instanceof ToolError && error.code === 'INVALID_ARGUMENT',
  );
});

test('click_element coordinate mode rejects out-of-bounds coordinates and dispatches mouse click with modifiers cleanup', async () => {
  const schema = zod.object(clickElement.schema);
  const events: string[] = [];
  let structured: Record<string, unknown> = {};

  const makeCtx = (width: number, height: number) =>
    ({
      getSelectedPage: () => ({
        evaluate: async () => ({width, height}),
        keyboard: {
          down: async (k: string) => {
            events.push(`down:${k}`);
          },
          up: async (k: string) => {
            events.push(`up:${k}`);
          },
        },
        mouse: {
          click: async (x: number, y: number, opts?: {button?: string}) => {
            events.push(`click:${x},${y},${opts?.button ?? 'left'}`);
          },
        },
      }),
    }) as never;

  // Out of bounds rejected before dispatch
  await assert.rejects(
    clickElement.handler(
      {params: schema.parse({x: 1200, y: 50})},
      noopRes,
      makeCtx(800, 600),
    ),
    (error: unknown) =>
      error instanceof ToolError && error.code === 'INVALID_ARGUMENT',
  );
  assert.deepEqual(events, []);

  // In bounds dispatches click and releases modifiers in reverse order
  await clickElement.handler(
    {
      params: schema.parse({
        x: 120,
        y: 240,
        button: 'right',
        modifiers: ['Shift', 'Alt'],
      }),
    },
    {
      appendResponseLine: () => undefined,
      setStructuredContent: (val: Record<string, unknown>) => {
        structured = val;
      },
    } as never,
    makeCtx(800, 600),
  );

  assert.deepEqual(events, [
    'down:Shift',
    'down:Alt',
    'click:120,240,right',
    'up:Alt',
    'up:Shift',
  ]);
  assert.deepEqual(structured, {action: 'click', x: 120, y: 240});
});
