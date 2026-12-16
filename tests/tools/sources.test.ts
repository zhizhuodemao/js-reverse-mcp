/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {zod} from '../../src/third_party/index.js';
import {ToolError} from '../../src/ToolError.js';
import {getScriptSource, searchInSources} from '../../src/tools/sources.js';

test('search_in_sources centers structured previews around matches in minified lines', async () => {
  const params = zod.object(searchInSources.schema).parse({
    query: 'needle-token',
  });
  const structured: Record<string, unknown> = {};
  await searchInSources.handler(
    {params},
    {
      appendResponseLine: () => undefined,
      setStructuredContent: (value: Record<string, unknown>) =>
        Object.assign(structured, value),
    } as never,
    {
      debuggerContext: {
        isEnabled: () => true,
        searchInScripts: async () => ({
          query: 'needle-token',
          matches: [
            {
              scriptId: 'minified-1',
              url: 'https://example.test/app.min.js',
              lineNumber: 0,
              lineContent: `${'x'.repeat(500)}needle-token${'y'.repeat(500)}`,
            },
          ],
        }),
      },
    } as never,
  );

  const [match] = structured.matches as Array<{lineContent: string}>;
  assert.match(match.lineContent, /needle-token/);
  assert.ok(match.lineContent.length <= params.maxLineLength + 6);
});

test('search_in_sources rejects invalid regex and centers regex previews on long lines', async () => {
  await assert.rejects(
    searchInSources.handler(
      {
        params: zod.object(searchInSources.schema).parse({
          query: '[unclosed',
          isRegex: true,
        }),
      },
      {appendResponseLine: () => undefined} as never,
      {debuggerContext: {isEnabled: () => true}} as never,
    ),
    (error: unknown) =>
      error instanceof ToolError && error.code === 'INVALID_ARGUMENT',
  );

  const structured: Record<string, unknown> = {};
  const longLine = `${'a'.repeat(600)}regexToken99${'b'.repeat(600)}`;
  const params = zod.object(searchInSources.schema).parse({
    query: 'regexToken\\d+',
    isRegex: true,
    maxLineLength: 80,
  });

  await searchInSources.handler(
    {params},
    {
      appendResponseLine: () => undefined,
      setStructuredContent: (value: Record<string, unknown>) =>
        Object.assign(structured, value),
    } as never,
    {
      debuggerContext: {
        isEnabled: () => true,
        searchInScripts: async () => ({
          query: params.query,
          matches: [
            {
              scriptId: 's-1',
              url: 'https://example.test/min.js',
              lineNumber: 0,
              lineContent: longLine,
            },
          ],
        }),
      },
    } as never,
  );

  const [match] = structured.matches as Array<{lineContent: string}>;
  assert.match(match.lineContent, /regexToken99/);
});

test('get_script_source populates structured preview metadata on the 4000/4001-char line boundary', async () => {
  const exact4000 = `//${'a'.repeat(3998)}`;
  const exact4001 = `//${'b'.repeat(3999)}`;

  const runRead = async (source: string) => {
    const structured: Record<string, unknown> = {};
    await getScriptSource.handler(
      {
        params: zod.object(getScriptSource.schema).parse({
          scriptId: 's-1',
          startLine: 1,
          endLine: 1,
        }),
      },
      {
        appendResponseLine: () => undefined,
        setStructuredContent: (value: Record<string, unknown>) =>
          Object.assign(structured, value),
      } as never,
      {
        debuggerContext: {
          isEnabled: () => true,
          getScriptSource: async () => ({scriptSource: source}),
        },
      } as never,
    );
    return structured;
  };

  const full = await runRead(exact4000);
  assert.equal(full.source, exact4000);
  assert.equal(full.truncated, undefined);

  const truncated = await runRead(exact4001);
  assert.deepEqual(truncated, {
    scriptId: 's-1',
    sourceType: 'javascript',
    startLine: 1,
    endLine: 1,
    totalLines: 1,
    totalChars: 4001,
    lineOffset: 0,
    source: `${exact4001.substring(0, 4000)}...`,
    truncated: true,
  });
});

test('get_script_source rejects invalid line, offset, length, and conflicting selector bounds', async () => {
  const schema = zod.object(getScriptSource.schema);
  assert.throws(() => schema.parse({scriptId: '1', startLine: 0}));
  assert.throws(() => schema.parse({scriptId: '1', endLine: 0}));
  assert.throws(() => schema.parse({scriptId: '1', offset: -1}));
  assert.throws(() => schema.parse({scriptId: '1', offset: 0, length: 0}));
  assert.throws(() => schema.parse({scriptId: '1', offset: 20, length: -10}));
  assert.equal(schema.parse({scriptId: '1', offset: 0}).offset, 0);

  const ctx = {
    debuggerContext: {
      isEnabled: () => true,
      getScriptSource: async () => ({scriptSource: 'a\nb\nc\nd\ne\n'}),
    },
  } as never;
  const noopRes = {
    appendResponseLine: () => undefined,
    setStructuredContent: () => undefined,
  } as never;

  for (const invalidParams of [
    {scriptId: '1', startLine: 5, endLine: 2},
    {url: 'https://example.test/a.js', scriptId: '1'},
    {scriptId: '1', offset: 0, startLine: 1},
    {scriptId: '1', length: 500},
    {scriptId: '1', startLine: 99},
    {scriptId: '1', offset: 9999},
  ]) {
    await assert.rejects(
      getScriptSource.handler(
        {params: schema.parse(invalidParams)},
        noopRes,
        ctx,
      ),
      (error: unknown) =>
        error instanceof ToolError && error.code === 'INVALID_ARGUMENT',
    );
  }
});

test('search_in_sources reports search coverage and rejects when all candidate scripts fail', async () => {
  await assert.rejects(
    searchInSources.handler(
      {params: zod.object(searchInSources.schema).parse({query: 'secret'})},
      {
        appendResponseLine: () => undefined,
        setStructuredContent: () => undefined,
      } as never,
      {
        debuggerContext: {
          isEnabled: () => true,
          searchInScripts: async () => ({
            query: 'secret',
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

  const lines: string[] = [];
  const structured: Record<string, unknown> = {};
  await searchInSources.handler(
    {params: zod.object(searchInSources.schema).parse({query: 'secret'})},
    {
      appendResponseLine: (line: string) => lines.push(line),
      setStructuredContent: (value: Record<string, unknown>) =>
        Object.assign(structured, value),
    } as never,
    {
      debuggerContext: {
        isEnabled: () => true,
        searchInScripts: async () => ({
          query: 'secret',
          matches: [],
          searchedScripts: 5,
          failedScripts: 1,
        }),
      },
    } as never,
  );
  assert.equal(structured.searchedScripts, 5);
  assert.equal(structured.failedScripts, 1);
  assert.equal(structured.totalMatches, 0);
  assert.match(lines.join('\n'), /1 script\(s\) could not be searched/);
});

test('search_in_sources computes exact raw columnNumber and offset across CRLF, CJK, emoji, regex, and multiple occurrences while caching source reads', async () => {
  const rawSource =
    '  const a = 1;\r\n' +
    '    const label = "🚀你好"; window.zzProbe = 1; window.zzProbe = 2;\r\n' +
    '  window.ZZPROBE = 3;';
  let sourceFetchCount = 0;
  const structured: Record<string, unknown> = {};

  await searchInSources.handler(
    {
      params: zod.object(searchInSources.schema).parse({
        query: 'window\\.zzprobe',
        isRegex: true,
        caseSensitive: false,
      }),
    },
    {
      appendResponseLine: () => undefined,
      setStructuredContent: (value: Record<string, unknown>) =>
        Object.assign(structured, value),
    } as never,
    {
      debuggerContext: {
        isEnabled: () => true,
        searchInScripts: async () => ({
          query: 'window\\.zzprobe',
          searchedScripts: 1,
          failedScripts: 0,
          matches: [
            {
              scriptId: 'sc-42',
              url: 'https://example.test/app.js',
              lineNumber: 1,
              lineContent:
                '    const label = "🚀你好"; window.zzProbe = 1; window.zzProbe = 2;',
            },
            {
              scriptId: 'sc-42',
              url: 'https://example.test/app.js',
              lineNumber: 2,
              lineContent: '  window.ZZPROBE = 3;',
            },
          ],
        }),
        getScriptSource: async () => {
          sourceFetchCount++;
          return {scriptSource: rawSource};
        },
      },
    } as never,
  );

  // One script source fetch shared across both matches in the same script.
  assert.equal(sourceFetchCount, 1);
  const matches = structured.matches as Array<{
    lineNumber: number;
    columnNumber: number;
    offset: number;
  }>;
  assert.equal(matches.length, 2);

  // Line 2 (0-based line 1): raw line keeps leading 4 spaces and UTF-16 length of "🚀你好".
  const line1ExpectedOffset = rawSource.indexOf('window.zzProbe = 1');
  const line1Start = rawSource.indexOf('\r\n') + 2;
  assert.equal(matches[0].lineNumber, 2);
  assert.equal(matches[0].columnNumber, line1ExpectedOffset - line1Start);
  assert.equal(matches[0].offset, line1ExpectedOffset);
  assert.equal(
    rawSource.substring(matches[0].offset, matches[0].offset + 14),
    'window.zzProbe',
  );

  // Line 3 (0-based line 2): leading 2 spaces preserved (not trimmed!).
  const line2ExpectedOffset = rawSource.indexOf('window.ZZPROBE');
  assert.equal(matches[1].lineNumber, 3);
  assert.equal(matches[1].columnNumber, 2);
  assert.equal(matches[1].offset, line2ExpectedOffset);
  assert.equal(
    rawSource.substring(matches[1].offset, matches[1].offset + 14),
    'window.ZZPROBE',
  );
});

test('search_in_sources and get_script_source align inline script document-global lines with script-local offsets', async () => {
  const inlineSource =
    '\nfunction demo() {\n  let x = 1;\n  window.targetMark = x;\n}';
  const scriptOrigin = {
    scriptId: 'inline-9',
    url: 'http://127.0.0.1/inline.html',
    startLine: 3,
    startColumn: 8,
    endLine: 7,
    endColumn: 1,
    hash: 'h',
  };
  const dbg = {
    isEnabled: () => true,
    getScriptById: () => scriptOrigin,
    getScriptSource: async () => ({scriptSource: inlineSource}),
    searchInScripts: async () => ({
      query: 'window.targetMark',
      searchedScripts: 1,
      failedScripts: 0,
      matches: [
        {
          scriptId: 'inline-9',
          url: scriptOrigin.url,
          lineNumber: 3,
          lineContent: '  window.targetMark = x;',
        },
      ],
    }),
  };

  const searchOut: Record<string, unknown> = {};
  await searchInSources.handler(
    {
      params: zod
        .object(searchInSources.schema)
        .parse({query: 'window.targetMark'}),
    },
    {
      appendResponseLine: () => undefined,
      setStructuredContent: (v: Record<string, unknown>) =>
        Object.assign(searchOut, v),
    } as never,
    {debuggerContext: dbg} as never,
  );

  const [hit] = searchOut.matches as Array<{
    lineNumber: number;
    columnNumber: number;
    offset: number;
  }>;
  // Document line = startLine(3) + localLine(3) + 1 = 7; col = 2
  assert.equal(hit.lineNumber, 7);
  assert.equal(hit.columnNumber, 2);
  assert.equal(
    inlineSource.substring(hit.offset, hit.offset + 17),
    'window.targetMark',
  );

  // Reading by document-global startLine/endLine returns the exact line.
  const lineRead: Record<string, unknown> = {};
  await getScriptSource.handler(
    {
      params: zod.object(getScriptSource.schema).parse({
        scriptId: 'inline-9',
        startLine: hit.lineNumber,
        endLine: hit.lineNumber,
      }),
    },
    {
      appendResponseLine: () => undefined,
      setStructuredContent: (v: Record<string, unknown>) =>
        Object.assign(lineRead, v),
    } as never,
    {debuggerContext: dbg} as never,
  );
  assert.equal(lineRead.startLine, 7);
  assert.equal(lineRead.endLine, 7);
  assert.equal(lineRead.source, '  window.targetMark = x;');
});

test('search_in_sources handles lone CR scripts and zero-width EOF regex matches seamlessly with get_script_source', async () => {
  // 1. Lone CR script (V8 searchInContent keeps lone \r on line 0)
  const crSource = 'const a = 1;\rconst crTarget = 2;';
  const crOut: Record<string, unknown> = {};
  await searchInSources.handler(
    {params: zod.object(searchInSources.schema).parse({query: 'crTarget'})},
    {
      appendResponseLine: () => undefined,
      setStructuredContent: (v: Record<string, unknown>) =>
        Object.assign(crOut, v),
    } as never,
    {
      debuggerContext: {
        isEnabled: () => true,
        searchInScripts: async () => ({
          query: 'crTarget',
          searchedScripts: 1,
          failedScripts: 0,
          matches: [
            {
              scriptId: 'cr-1',
              url: 'http://127.0.0.1/cr.js',
              lineNumber: 0,
              lineContent: crSource,
            },
          ],
        }),
        getScriptSource: async () => ({scriptSource: crSource}),
      },
    } as never,
  );
  const [crHit] = crOut.matches as Array<{
    lineNumber: number;
    columnNumber: number;
    offset: number;
    lineContent: string;
  }>;
  // crSource has 2 ECMAScript lines split by \r: "const a = 1;" (line 1) and "const crTarget = 2;" (line 2)
  assert.equal(crHit.lineNumber, 2);
  assert.equal(crHit.columnNumber, 'const '.length);
  assert.equal(crHit.offset, crSource.indexOf('crTarget'));
  assert.equal(crHit.lineContent, 'const crTarget = 2;');

  // 2. Regex "$" matching at EOF returns offset === source.length, which get_script_source accepts.
  const exactSource = `//${'z'.repeat(3998)}`;
  const eofOut: Record<string, unknown> = {};
  await searchInSources.handler(
    {
      params: zod.object(searchInSources.schema).parse({
        query: '$',
        isRegex: true,
      }),
    },
    {
      appendResponseLine: () => undefined,
      setStructuredContent: (v: Record<string, unknown>) =>
        Object.assign(eofOut, v),
    } as never,
    {
      debuggerContext: {
        isEnabled: () => true,
        searchInScripts: async () => ({
          query: '$',
          searchedScripts: 1,
          failedScripts: 0,
          matches: [
            {
              scriptId: 'eof-1',
              url: 'http://127.0.0.1/exact4000.js',
              lineNumber: 0,
              lineContent: exactSource,
            },
          ],
        }),
        getScriptSource: async () => ({scriptSource: exactSource}),
      },
    } as never,
  );
  const [eofHit] = eofOut.matches as Array<{offset: number}>;
  assert.equal(eofHit.offset, 4000);

  const readAtEof: Record<string, unknown> = {};
  await getScriptSource.handler(
    {
      params: zod.object(getScriptSource.schema).parse({
        scriptId: 'eof-1',
        offset: eofHit.offset,
      }),
    },
    {
      appendResponseLine: () => undefined,
      setStructuredContent: (v: Record<string, unknown>) =>
        Object.assign(readAtEof, v),
    } as never,
    {
      debuggerContext: {
        isEnabled: () => true,
        getScriptSource: async () => ({scriptSource: exactSource}),
      },
    } as never,
  );
  assert.equal(readAtEof.startOffset, 4000);
  assert.equal(readAtEof.endOffset, 4000);
  assert.equal(readAtEof.source, '');
});

test('get_script_source reports accurate out-of-range error when only endLine is below inline script start', async () => {
  await assert.rejects(
    getScriptSource.handler(
      {
        params: zod.object(getScriptSource.schema).parse({
          scriptId: '4',
          endLine: 50,
        }),
      },
      {
        appendResponseLine: () => undefined,
        setStructuredContent: () => undefined,
      } as never,
      {
        debuggerContext: {
          isEnabled: () => true,
          getScriptById: () => ({
            scriptId: '4',
            url: 'http://127.0.0.1/page.html',
            startLine: 99,
            startColumn: 8,
            endLine: 103,
            endColumn: 0,
            hash: 'h',
            hasSourceURL: false,
          }),
          getScriptSource: async () => ({
            scriptSource: 'l1\nl2\nl3\nl4\nl5',
          }),
        },
      } as never,
    ),
    (error: unknown) =>
      error instanceof ToolError &&
      error.code === 'INVALID_ARGUMENT' &&
      error.message.includes('endLine (50)') &&
      error.message.includes('100-104') &&
      !error.message.includes('startLine (100)'),
  );
});

test('search expands matching ECMAScript lines before minified filtering and source reads preserve separators', async () => {
  const block = 'mark1\rmark2\u2028mark3\u2029' + 'x'.repeat(10001) + 'mark4';
  const source = 'first\r\n' + block;
  const ctx = {
    debuggerContext: {
      isEnabled: () => true,
      getScriptSource: async () => ({scriptSource: source}),
      searchInScripts: async () => ({
        searchedScripts: 1,
        failedScripts: 0,
        matches: [{scriptId: '1', lineNumber: 1, lineContent: block}],
      }),
    },
  } as never;
  const result: Record<string, unknown> = {};
  const response = {
    appendResponseLine: () => undefined,
    setStructuredContent: (v: Record<string, unknown>) =>
      Object.assign(result, v),
  } as never;
  await searchInSources.handler(
    {
      params: zod
        .object(searchInSources.schema)
        .parse({query: 'mark', excludeMinified: true, maxResults: 2}),
    },
    response,
    ctx,
  );
  assert.equal(result.totalMatches, 3);
  assert.equal(result.skippedMinified, 1);
  assert.deepEqual(
    (result.matches as Array<{lineNumber: number; offset: number}>).map(m => [
      m.lineNumber,
      m.offset,
    ]),
    [
      [2, 7],
      [3, 13],
    ],
  );
  await getScriptSource.handler(
    {
      params: zod
        .object(getScriptSource.schema)
        .parse({scriptId: '1', startLine: 1, endLine: 4}),
    },
    response,
    ctx,
  );
  assert.equal(result.source, 'first\r\nmark1\rmark2\u2028mark3');
});
