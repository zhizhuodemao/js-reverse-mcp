/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {executeTool} from '../src/executeTool.js';
import {Mutex} from '../src/Mutex.js';
import {zod} from '../src/third_party/index.js';
import {ToolError} from '../src/ToolError.js';
import {ToolCategory} from '../src/tools/categories.js';
import {createToolRegistry} from '../src/tools/registry.js';
import {
  createToolOutputSchema,
  type Context,
  type ToolDefinition,
} from '../src/tools/ToolDefinition.js';

function createTool(
  overrides: Partial<ToolDefinition> & {name: string},
): ToolDefinition {
  return {
    description: 'test tool',
    annotations: {
      category: ToolCategory.DEBUGGING,
      readOnlyHint: true,
    },
    schema: {},
    handler: async (_request, response) => {
      response.appendResponseLine('done');
      response.setStructuredContent({okField: true});
    },
    ...overrides,
  };
}

test('createToolRegistry sorts definitions and rejects duplicate names', () => {
  const names = createToolRegistry([
    createTool({name: 'z'}),
    createTool({name: 'a'}),
  ]).map(tool => tool.name);
  assert.deepEqual(names, ['a', 'z']);
  assert.throws(
    () =>
      createToolRegistry([
        createTool({name: 'dup'}),
        createTool({name: 'dup'}),
      ]),
    /Duplicate MCP tool name/,
  );
});

test('executeTool enforces URL guard, capabilities, handler, and post-URL guard in order', async () => {
  const order: string[] = [];
  const mutex = new Mutex();
  const tool = createTool({
    name: 'inspect_sample',
    capabilities: ['network'],
    handler: async (_request, response) => {
      order.push('handler');
      response.appendResponseLine('sample result');
      response.setStructuredContent({value: 1});
    },
  });

  const result = await executeTool(
    tool,
    {},
    {
      mutex,
      getContext: async () =>
        ({
          getSelectedPage: () => ({url: () => 'https://example.test/'}),
          ensureCapabilities: async (caps: readonly string[]) => {
            order.push(`caps:${caps.join(',')}`);
          },
        }) as unknown as Context,
      assertUrlAllowed: url => {
        order.push(`url:${url}`);
      },
    },
  );

  assert.equal(result.isError, undefined);
  assert.deepEqual(order, [
    'url:https://example.test/',
    'caps:network',
    'handler',
    'url:https://example.test/',
  ]);
  assert.deepEqual(result.structuredContent, {
    ok: true,
    tool: 'inspect_sample',
    summary: 'sample result',
    data: {value: 1},
  });
});

test('executeTool rejects unknown parameters instead of silently dropping them', async () => {
  let ran = false;
  const tool = createTool({
    name: 'list_sample',
    schema: {},
    handler: async () => {
      ran = true;
    },
  });

  const result = await executeTool(
    tool,
    {urlFIlter: 'typo'},
    {
      mutex: new Mutex(),
      getContext: async () => {
        throw new Error('should not acquire context on invalid params');
      },
    },
  );

  assert.equal(ran, false);
  assert.equal(result.isError, true);
  assert.equal(
    (result.structuredContent as {error: {code: string}}).error.code,
    'INVALID_ARGUMENT',
  );
  assert.match(
    (result.structuredContent as {error: {message: string}}).error.message,
    /urlFIlter/,
  );
});

test('executeTool fails loudly when structured output violates outputSchema', async () => {
  const tool = createTool({
    name: 'bad_output',
    outputSchema: createToolOutputSchema({
      requiredCount: zod.number().int(),
    }),
    handler: async (_request, response) => {
      response.appendResponseLine('bad output');
      response.setStructuredContent({wrongField: 'oops'});
    },
  });

  const result = await executeTool(
    tool,
    {},
    {
      mutex: new Mutex(),
      getContext: async () =>
        ({
          getSelectedPage: () => ({url: () => 'https://example.test/'}),
          ensureCapabilities: async () => undefined,
        }) as unknown as Context,
    },
  );

  assert.equal(result.isError, true);
  assert.equal(
    (result.structuredContent as {error: {code: string}}).error.code,
    'INTERNAL',
  );
  assert.match(
    (result.structuredContent as {error: {message: string}}).error.message,
    /violating its outputSchema/,
  );
});

test('executeTool aborts before running write handler when ensureCapabilities times out', async () => {
  let writeCalls = 0;
  const tool = createTool({
    name: 'write_after_cap',
    annotations: {
      category: ToolCategory.DEBUGGING,
      readOnlyHint: false,
    },
    capabilities: ['debugger'],
    handler: async () => {
      writeCalls++;
    },
  });

  const result = await executeTool(
    tool,
    {},
    {
      mutex: new Mutex(),
      defaultTimeoutMs: 20,
      getContext: async () =>
        ({
          getSelectedPage: () => ({url: () => 'https://example.test/'}),
          ensureCapabilities: async () => {
            await new Promise(resolve => setTimeout(resolve, 80));
          },
        }) as unknown as Context,
    },
  );

  assert.equal(writeCalls, 0, 'handler must not run after capability timeout');
  assert.equal(result.isError, true);
  assert.equal(
    (result.structuredContent as {error: {code: string; retryable: boolean}})
      .error.code,
    'TIMEOUT',
  );
});

test('executeTool skips selected-page URL guard for page recovery tools', async () => {
  const checkedUrls: string[] = [];
  const tool = createTool({
    name: 'select_page',
    handler: async (_request, response) => {
      response.appendResponseLine('recovered');
    },
  });

  const result = await executeTool(
    tool,
    {},
    {
      mutex: new Mutex(),
      getContext: async () =>
        ({
          getSelectedPage: () => {
            throw new Error('should not inspect selected page');
          },
          ensureCapabilities: async () => undefined,
        }) as unknown as Context,
      assertUrlAllowed: url => {
        checkedUrls.push(url);
      },
    },
  );

  assert.equal(result.isError, undefined);
  assert.deepEqual(checkedUrls, []);
});

test('executeTool normalizes errors into structuredContent and releases the mutex', async () => {
  const mutex = new Mutex();
  const failingTool = createTool({
    name: 'fail_once',
    handler: async () => {
      throw new ToolError('PRECONDITION_FAILED', 'Not ready yet', {
        retryable: true,
      });
    },
  });

  const errResult = await executeTool(
    failingTool,
    {},
    {
      mutex,
      getContext: async () =>
        ({
          getSelectedPage: () => ({url: () => 'https://example.test/'}),
          ensureCapabilities: async () => undefined,
        }) as unknown as Context,
      assertUrlAllowed: () => undefined,
    },
  );

  assert.equal(errResult.isError, true);
  assert.deepEqual(errResult.structuredContent, {
    ok: false,
    tool: 'fail_once',
    summary: 'Not ready yet',
    error: {
      code: 'PRECONDITION_FAILED',
      message: 'Not ready yet',
      retryable: true,
    },
  });

  // Mutex must be free for the next call.
  const nextResult = await executeTool(
    createTool({name: 'succeed_next'}),
    {},
    {
      mutex,
      getContext: async () =>
        ({
          getSelectedPage: () => ({url: () => 'https://example.test/'}),
          ensureCapabilities: async () => undefined,
        }) as unknown as Context,
      assertUrlAllowed: () => undefined,
    },
  );
  assert.equal(nextResult.isError, undefined);
});

test('debugger control tools use debuggerMutex instead of blocking behind toolMutex', async () => {
  const mutex = new Mutex();
  const debuggerMutex = new Mutex();
  const heldGuard = await mutex.acquire();
  try {
    const tool = createTool({
      name: 'pause_or_resume',
      handler: async (_request, response) => {
        response.appendResponseLine('Execution resumed.');
        response.setStructuredContent({action: 'resume', state: 'running'});
      },
    });
    const result = await executeTool(
      tool,
      {},
      {
        mutex,
        debuggerMutex,
        defaultTimeoutMs: 50,
        getContext: async () =>
          ({
            getSelectedPage: () => ({url: () => 'https://example.test/'}),
            ensureCapabilities: async () => undefined,
          }) as unknown as Context,
        assertUrlAllowed: () => undefined,
      },
    );
    assert.equal(result.isError, undefined);
  } finally {
    heldGuard.dispose();
  }
});

test('close_browser uses closeBrowserSession without lazily launching a browser via getContext', async () => {
  const mutex = new Mutex();
  const lifecycleMutex = new Mutex();
  const heldGuard = await mutex.acquire();
  let getContextCalled = false;
  let closeSessionCalled = 0;

  try {
    const tool = createTool({
      name: 'close_browser',
      requiresBrowser: false,
      handler: async (_request, response, context) => {
        const res = await context.closeBrowser!();
        response.appendResponseLine(res.closed ? 'closed' : 'none');
        response.setStructuredContent({
          closed: res.closed,
          mode: res.closeMode,
        });
      },
    });
    const result = await executeTool(
      tool,
      {},
      {
        mutex,
        lifecycleMutex,
        defaultTimeoutMs: 50,
        getContext: async () => {
          getContextCalled = true;
          throw new Error('must not launch browser during close_browser');
        },
        closeBrowserSession: async () => {
          closeSessionCalled++;
          return {closed: true, closeMode: 'persistent-context'};
        },
      },
    );
    assert.equal(result.isError, undefined);
    assert.equal(getContextCalled, false);
    assert.equal(closeSessionCalled, 1);
  } finally {
    heldGuard.dispose();
  }
});
