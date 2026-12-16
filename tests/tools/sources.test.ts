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
