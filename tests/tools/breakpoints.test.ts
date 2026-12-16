/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {zod} from '../../src/third_party/index.js';
import {ToolError} from '../../src/ToolError.js';
import {removeBreakpoint, setBreakpoint} from '../../src/tools/breakpoints.js';
import {removeInitScript} from '../../src/tools/initScripts.js';

test('set_breakpoint enforces mutually exclusive locator modes and supports url/scriptId coordinates', async () => {
  const schema = zod.object(setBreakpoint.schema);
  const noopRes = {
    appendResponseLine: () => undefined,
    setStructuredContent: () => undefined,
  } as never;

  const calls: string[] = [];
  const ctx = {
    debuggerContext: {
      isEnabled: () => true,
      setBreakpoint: async (url: string, line: number, col: number) => {
        calls.push(`url:${url}:${line}:${col}`);
        return {
          breakpointId: 'bp-url',
          url,
          lineNumber: line,
          columnNumber: col,
          locations: [],
        };
      },
      setBreakpointByScriptId: async (
        scriptId: string,
        line: number,
        col: number,
      ) => {
        calls.push(`script:${scriptId}:${line}:${col}`);
        return {
          breakpointId: 'bp-inline',
          url: '',
          scriptId,
          lineNumber: line,
          columnNumber: col,
          locations: [{scriptId, lineNumber: line, columnNumber: col}],
        };
      },
      getScriptSource: async () => ({scriptSource: 'line1\nline2\n'}),
    },
  } as never;

  // Invalid combinations must throw INVALID_ARGUMENT.
  for (const invalid of [
    {},
    {url: 'https://a.test/app.js'},
    {scriptId: '42'},
    {url: 'https://a.test/app.js', scriptId: '42', lineNumber: 1},
    {url: 'https://a.test/app.js', lineNumber: 1, urlFilter: 'app'},
    {text: 'foo', lineNumber: 1},
  ]) {
    await assert.rejects(
      setBreakpoint.handler({params: schema.parse(invalid)}, noopRes, ctx),
      (error: unknown) =>
        error instanceof ToolError && error.code === 'INVALID_ARGUMENT',
    );
  }

  // URL coordinate mode converts 1-based line to 0-based CDP line.
  let structured: Record<string, unknown> = {};
  await setBreakpoint.handler(
    {
      params: schema.parse({
        url: 'https://a.test/app.js',
        lineNumber: 2,
        columnNumber: 5,
      }),
    },
    {
      appendResponseLine: () => undefined,
      setStructuredContent: (val: Record<string, unknown>) => {
        structured = val;
      },
    } as never,
    ctx,
  );
  assert.equal(structured.restorable, true);
  assert.equal(structured.lineNumber, 2);
  assert.equal(structured.columnNumber, 5);

  // scriptId coordinate mode supports inline/eval scripts and reports restorable=false.
  await setBreakpoint.handler(
    {
      params: schema.parse({
        scriptId: 'eval-7',
        lineNumber: 1,
        columnNumber: 3,
      }),
    },
    {
      appendResponseLine: () => undefined,
      setStructuredContent: (val: Record<string, unknown>) => {
        structured = val;
      },
    } as never,
    ctx,
  );
  assert.equal(structured.restorable, false);
  assert.equal(structured.scriptId, 'eval-7');
  assert.deepEqual(calls, [
    'url:https://a.test/app.js:1:5',
    'script:eval-7:0:3',
  ]);
});

test('set_breakpoint expands multiple occurrences on a single line and marks scriptId breakpoints non-restorable', async () => {
  const schema = zod.object(setBreakpoint.schema);
  let capturedCol = -1;
  await setBreakpoint.handler(
    {
      params: schema.parse({
        text: 'window.mark',
        occurrence: 2,
      }),
    },
    {
      appendResponseLine: () => undefined,
      setStructuredContent: () => undefined,
    } as never,
    {
      debuggerContext: {
        isEnabled: () => true,
        searchInScripts: async () => ({
          query: 'window.mark',
          matches: [
            {
              scriptId: 's-1',
              url: 'https://example.test/min.js',
              lineNumber: 0,
              lineContent: 'window.mark = 1; window.mark = 2;',
            },
          ],
        }),
        getScriptById: () => ({
          scriptId: 's-1',
          url: 'https://example.test/min.js',
        }),
        getScriptSource: async () => ({
          scriptSource: 'window.mark = 1; window.mark = 2;',
        }),
        setBreakpoint: async (url: string, line: number, col: number) => {
          capturedCol = col;
          return {
            breakpointId: 'bp-min-2',
            url,
            lineNumber: line,
            columnNumber: col,
            restorable: true,
            locations: [],
          };
        },
      },
    } as never,
  );
  assert.equal(capturedCol, 17);

  let structured: Record<string, unknown> = {};
  await setBreakpoint.handler(
    {params: schema.parse({scriptId: 'ext-7', lineNumber: 1})},
    {
      appendResponseLine: () => undefined,
      setStructuredContent: (val: Record<string, unknown>) => {
        structured = val;
      },
    } as never,
    {
      debuggerContext: {
        isEnabled: () => true,
        setBreakpointByScriptId: async () => ({
          breakpointId: 'bp-ext-7',
          url: 'https://example.test/ext.js',
          scriptId: 'ext-7',
          lineNumber: 0,
          columnNumber: 0,
          restorable: false,
          locations: [],
        }),
      },
    } as never,
  );
  assert.equal(structured.restorable, false);
});

test('remove_breakpoint allows removing empty-string XHR pattern and rejects conflicting args', async () => {
  const removedUrls: string[] = [];
  const ctx = {
    debuggerContext: {
      isEnabled: () => true,
      isPaused: () => false,
      removeXHRBreakpoint: async (url: string) => {
        removedUrls.push(url);
      },
    },
  } as never;
  const noopRes = {
    appendResponseLine: () => undefined,
    setStructuredContent: () => undefined,
  } as never;

  await removeBreakpoint.handler(
    {params: {action: 'remove_xhr', url: ''}},
    noopRes,
    ctx,
  );
  assert.deepEqual(removedUrls, ['']);

  await assert.rejects(
    removeBreakpoint.handler(
      {params: {action: 'remove_all', url: '/api'}},
      noopRes,
      ctx,
    ),
    (error: unknown) =>
      error instanceof ToolError && error.code === 'INVALID_ARGUMENT',
  );
});

test('remove_init_script enforces id XOR all=true', async () => {
  const noopRes = {
    appendResponseLine: () => undefined,
    setStructuredContent: () => undefined,
  } as never;
  for (const invalid of [{}, {id: '1', all: true}, {all: false}]) {
    await assert.rejects(
      removeInitScript.handler({params: invalid}, noopRes, {} as never),
      (error: unknown) =>
        error instanceof ToolError && error.code === 'INVALID_ARGUMENT',
    );
  }
});
