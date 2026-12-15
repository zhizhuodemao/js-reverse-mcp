/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {zod} from '../../src/third_party/index.js';
import {ToolError} from '../../src/ToolError.js';
import {fillElement, pressKey} from '../../src/tools/interaction.js';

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
