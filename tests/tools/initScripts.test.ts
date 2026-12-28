/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {zod} from '../../src/third_party/index.js';
import {
  addInitScript,
  listInitScripts,
  removeInitScript,
} from '../../src/tools/initScripts.js';
import type {InitScriptEntry} from '../../src/tools/ToolDefinition.js';

function createResponseRecorder() {
  const lines: string[] = [];
  let structured: Record<string, unknown> = {};
  return {
    lines,
    getStructured: () => structured,
    response: {
      appendResponseLine: (line: string) => lines.push(line),
      setStructuredContent: (val: Record<string, unknown>) => {
        structured = val;
      },
    } as never,
  };
}

test('add_init_script defaults allFrames=false and surfaces allFrames=true in add/list outputs', async () => {
  const addSchema = zod.object(addInitScript.schema);
  const listSchema = zod.object(listInitScripts.schema);
  const entries: InitScriptEntry[] = [];
  const calls: Array<{source: string; name?: string; allFrames?: boolean}> = [];

  const mockContext = {
    addInitScript: async (
      source: string,
      name?: string,
      allFrames?: boolean,
    ): Promise<InitScriptEntry> => {
      calls.push({source, name, allFrames});
      const entry: InitScriptEntry = {
        id: String(entries.length + 1),
        ...(name ? {name} : {}),
        source,
        allFrames: Boolean(allFrames),
        createdAt: Date.now(),
      };
      entries.push(entry);
      return entry;
    },
    listInitScripts: () => [...entries],
  } as never;

  const rec1 = createResponseRecorder();
  await addInitScript.handler(
    {params: addSchema.parse({source: 'window.__a = 1;', name: 'main-only'})},
    rec1.response,
    mockContext,
  );
  assert.deepEqual(calls[0], {
    source: 'window.__a = 1;',
    name: 'main-only',
    allFrames: false,
  });
  assert.equal(rec1.getStructured().allFrames, false);
  assert.ok(rec1.lines.some(l => l.includes('selected page session')));

  const rec2 = createResponseRecorder();
  await addInitScript.handler(
    {
      params: addSchema.parse({
        source: 'window.__b = 2;',
        name: 'oopif-hook',
        allFrames: true,
      }),
    },
    rec2.response,
    mockContext,
  );
  assert.deepEqual(calls[1], {
    source: 'window.__b = 2;',
    name: 'oopif-hook',
    allFrames: true,
  });
  assert.equal(rec2.getStructured().allFrames, true);
  assert.ok(rec2.lines.some(l => l.includes('cross-origin OOPIFs')));

  const listRec = createResponseRecorder();
  await listInitScripts.handler(
    {params: listSchema.parse({})},
    listRec.response,
    mockContext,
  );
  const listed = listRec.getStructured().scripts as Array<{
    id: string;
    name: string | null;
    allFrames: boolean;
  }>;
  assert.equal(listed.length, 2);
  assert.equal(listed[0].allFrames, false);
  assert.equal(listed[1].allFrames, true);
  assert.ok(listRec.lines.some(l => l.includes('[allFrames]')));
});

test('remove_init_script enforces id vs all mutual exclusion', async () => {
  const removeSchema = zod.object(removeInitScript.schema);
  const rec = createResponseRecorder();
  await assert.rejects(
    () =>
      removeInitScript.handler(
        {params: removeSchema.parse({id: '1', all: true})},
        rec.response,
        {} as never,
      ),
    /either id or all=true/i,
  );
});
