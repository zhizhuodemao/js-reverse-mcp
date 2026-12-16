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
        getScriptsByUrl: () => [{scriptId: 's-1'}, {scriptId: 's-2'}],
        getScriptById: () => ({
          scriptId: 's-1',
          url: 'https://example.test/min.js',
        }),
        getScriptSource: async () => ({
          scriptSource: 'window.mark = 1; window.mark = 2;',
        }),
        setBreakpointByScriptId: async (
          scriptId: string,
          line: number,
          col: number,
        ) => {
          assert.equal(scriptId, 's-1');
          capturedCol = col;
          return {
            breakpointId: 'bp-min-2',
            scriptId,
            lineNumber: line,
            columnNumber: col,
            restorable: false,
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

test('set_breakpoint(text) reports CDP_ERROR instead of NOT_FOUND when all candidate scripts fail search', async () => {
  await assert.rejects(
    setBreakpoint.handler(
      {params: {text: 'window.target'}},
      {
        appendResponseLine: () => undefined,
        setStructuredContent: () => undefined,
      } as never,
      {
        debuggerContext: {
          isEnabled: () => true,
          searchInScripts: async () => ({
            query: 'window.target',
            matches: [],
            searchedScripts: 0,
            failedScripts: 2,
          }),
        },
      } as never,
    ),
    (error: unknown) =>
      error instanceof ToolError &&
      error.code === 'CDP_ERROR' &&
      error.message.includes('all 2 candidate script(s)'),
  );
});

test('set_breakpoint(text) converts inline script coordinates using startLine and startColumn', async () => {
  const calls: Array<{url: string; line: number; col: number}> = [];
  const lines: string[] = [];
  const structured: Record<string, unknown> = {};

  // Case 1: multi-line inline <script> starting on HTML line 4 (0-based 3)
  await setBreakpoint.handler(
    {params: {text: 'window.targetMark'}},
    {
      appendResponseLine: (line: string) => lines.push(line),
      setStructuredContent: (val: Record<string, unknown>) =>
        Object.assign(structured, val),
    } as never,
    {
      debuggerContext: {
        isEnabled: () => true,
        searchInScripts: async () => ({
          query: 'window.targetMark',
          searchedScripts: 1,
          failedScripts: 0,
          matches: [
            {
              scriptId: 'inline-1',
              url: 'http://127.0.0.1/page.html',
              lineNumber: 6,
              lineContent: '  window.targetMark = 1;',
            },
          ],
        }),
        getScriptSource: async () => ({
          scriptSource: '\n\n\n\n\n\n  window.targetMark = 1;\n',
        }),
        getScriptsByUrl: () => [{}],
        getScriptById: () => ({
          scriptId: 'inline-1',
          url: 'http://127.0.0.1/page.html',
          startLine: 3,
          startColumn: 8,
          endLine: 11,
          endColumn: 0,
          hash: 'h',
        }),
        setBreakpoint: async (url: string, line: number, col: number) => {
          calls.push({url, line, col});
          return {
            breakpointId: 'bp-1',
            url,
            lineNumber: line,
            columnNumber: col,
            restorable: true,
            locations: [
              {scriptId: 'inline-1', lineNumber: line, columnNumber: col},
            ],
          };
        },
      },
    } as never,
  );

  // 0-based doc line = 3 + 6 = 9 -> 1-based line 10, col 2 (not shifted on non-first line)
  assert.deepEqual(calls, [
    {url: 'http://127.0.0.1/page.html', line: 9, col: 2},
  ]);
  assert.equal(structured.lineNumber, 10);
  assert.equal(structured.columnNumber, 2);

  // Case 2: single-line inline <script> on HTML line 4 with startColumn = 12
  calls.length = 0;
  await setBreakpoint.handler(
    {params: {text: 'window.targetMark'}},
    {
      appendResponseLine: () => undefined,
      setStructuredContent: (val: Record<string, unknown>) =>
        Object.assign(structured, val),
    } as never,
    {
      debuggerContext: {
        isEnabled: () => true,
        searchInScripts: async () => ({
          query: 'window.targetMark',
          searchedScripts: 1,
          failedScripts: 0,
          matches: [
            {
              scriptId: 'inline-2',
              url: 'http://127.0.0.1/one-line.html',
              lineNumber: 0,
              lineContent: 'const a = 1; window.targetMark = 2;',
            },
          ],
        }),
        getScriptSource: async () => ({
          scriptSource: 'const a = 1; window.targetMark = 2;',
        }),
        getScriptsByUrl: () => [{}],
        getScriptById: () => ({
          scriptId: 'inline-2',
          url: 'http://127.0.0.1/one-line.html',
          startLine: 3,
          startColumn: 12,
          endLine: 3,
          endColumn: 47,
          hash: 'h2',
        }),
        setBreakpoint: async (url: string, line: number, col: number) => {
          calls.push({url, line, col});
          return {
            breakpointId: 'bp-2',
            url,
            lineNumber: line,
            columnNumber: col,
            restorable: true,
            locations: [
              {scriptId: 'inline-2', lineNumber: line, columnNumber: col},
            ],
          };
        },
      },
    } as never,
  );

  // 0-based doc line = 3 + 0 = 3 -> 1-based line 4; doc col = 12 + 13 = 25
  assert.deepEqual(calls, [
    {url: 'http://127.0.0.1/one-line.html', line: 3, col: 25},
  ]);
  assert.equal(structured.lineNumber, 4);
  assert.equal(structured.columnNumber, 25);

  // Case 3: inline <script> with //# sourceURL=... (hasSourceURL=true) stays at (0, 0) origin
  calls.length = 0;
  await setBreakpoint.handler(
    {params: {text: 'window.targetMark'}},
    {
      appendResponseLine: () => undefined,
      setStructuredContent: (val: Record<string, unknown>) =>
        Object.assign(structured, val),
    } as never,
    {
      debuggerContext: {
        isEnabled: () => true,
        searchInScripts: async () => ({
          query: 'window.targetMark',
          searchedScripts: 1,
          failedScripts: 0,
          matches: [
            {
              scriptId: 'inline-named',
              url: 'fixture-named.js',
              lineNumber: 2,
              lineContent: '  window.targetMark = 42;',
            },
          ],
        }),
        getScriptSource: async () => ({
          scriptSource:
            'window.run = function() {\n  window.a = 1;\n  window.targetMark = 42;\n};\n//# sourceURL=fixture-named.js',
        }),
        getScriptById: () => ({
          scriptId: 'inline-named',
          url: 'fixture-named.js',
          startLine: 10,
          startColumn: 8,
          endLine: 14,
          endColumn: 30,
          hash: 'h3',
          hasSourceURL: true,
        }),
        setBreakpointByScriptId: async (
          id: string,
          line: number,
          col: number,
        ) => {
          assert.equal(id, 'inline-named');
          const url = 'fixture-named.js';
          calls.push({url, line, col});
          return {
            breakpointId: 'bp-3',
            url,
            lineNumber: line,
            columnNumber: col,
            restorable: false,
            locations: [
              {scriptId: 'inline-named', lineNumber: line, columnNumber: col},
            ],
          };
        },
      },
    } as never,
  );
  assert.deepEqual(calls, [{url: 'fixture-named.js', line: 2, col: 2}]);
  assert.equal(structured.lineNumber, 3);
  assert.equal(structured.restorable, false);
  assert.equal(structured.columnNumber, 2);
});

test('set_breakpoint(text) refuses with CDP_ERROR on partial search failure instead of picking another script', async () => {
  let setBreakpointCalls = 0;
  const ctx = {
    debuggerContext: {
      isEnabled: () => true,
      searchInScripts: async () => ({
        query: 'demo()',
        searchedScripts: 1,
        failedScripts: 1,
        matches: [
          {
            scriptId: 's-2',
            url: 'http://127.0.0.1/demo2.js',
            lineNumber: 0,
            lineContent: 'demo();',
          },
        ],
      }),
      getScriptSource: async () => ({scriptSource: 'demo();'}),
      getScriptById: () => ({
        scriptId: 's-2',
        url: 'http://127.0.0.1/demo2.js',
        startLine: 0,
        startColumn: 0,
        endLine: 0,
        endColumn: 7,
        hash: 'h',
      }),
      setBreakpoint: async () => {
        setBreakpointCalls++;
        throw new Error('must not be called');
      },
    },
  } as never;
  const noopRes = {
    appendResponseLine: () => undefined,
    setStructuredContent: () => undefined,
  } as never;

  for (const occurrence of [1, 2]) {
    await assert.rejects(
      setBreakpoint.handler(
        {params: {text: 'demo()', occurrence}},
        noopRes,
        ctx,
      ),
      (error: unknown) =>
        error instanceof ToolError &&
        error.code === 'CDP_ERROR' &&
        error.message.includes('incomplete') &&
        error.message.includes('1 of 2'),
    );
  }
  assert.equal(setBreakpointCalls, 0);
});
