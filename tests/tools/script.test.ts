/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import {ToolError} from '../../src/ToolError.js';
import {evaluateScript} from '../../src/tools/script.js';

function createResponse(lines: string[]) {
  return {
    appendResponseLine(value: string) {
      lines.push(value);
    },
    setStructuredContent() {
      return undefined;
    },
  };
}

test('evaluate_script mainWorld directly targets the selected frame main world', async () => {
  const lines: string[] = [];
  let expression = '';
  let isolatedContext: boolean | undefined;
  const debugger_ = {
    isEnabled: () => true,
    isPaused: () => false,
  };
  const frame = {
    evaluate: async (
      value: string,
      _arg: unknown,
      useIsolatedContext: boolean,
    ) => {
      expression = value;
      isolatedContext = useIsolatedContext;
      return JSON.stringify({type: 'json', data: '42'});
    },
  };

  await evaluateScript.handler(
    {
      params: {
        function: '() => window.pageDefinedValue',
        mainWorld: true,
        confirmOverwrite: false,
      },
    },
    createResponse(lines) as never,
    {
      debuggerContext: debugger_,
      terminateExecution: async () => undefined,
      getSelectedFrame: () => frame,
    } as never,
  );

  assert.match(expression, /window\.pageDefinedValue/);
  assert.equal(isolatedContext, false);
  assert.match(lines.join('\n'), /returned:[\s\S]*42/);
});

test('evaluate_script terminates active Runtime work when cancelled', async () => {
  const controller = new AbortController();
  const evaluation = Promise.withResolvers<string>();
  let terminateCalls = 0;
  const call = evaluateScript.handler(
    {
      params: {
        function: 'async () => 1',
        mainWorld: true,
        confirmOverwrite: false,
      },
      signal: controller.signal,
    },
    createResponse([]) as never,
    {
      debuggerContext: {
        isEnabled: () => false,
        isPaused: () => false,
      },
      terminateExecution: async () => {
        terminateCalls++;
      },
      getSelectedFrame: () => ({
        evaluate: () => evaluation.promise,
      }),
    } as never,
  );

  controller.abort(new Error('cancelled'));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(terminateCalls, 1);
  evaluation.resolve(JSON.stringify({type: 'json', data: '1'}));
  await assert.rejects(call, /cancelled/);
});

test('evaluate_script accepts a running-page local file at the 10 MiB limit', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-script-input-'));
  const input = path.join(root, 'input.bin');
  await fs.writeFile(input, Buffer.alloc(10 * 1024 * 1024, 0xff));
  let expression = '';

  try {
    await evaluateScript.handler(
      {
        params: {
          function: '({localFile}) => localFile.size',
          mainWorld: true,
          confirmOverwrite: false,
          localFilePath: input,
        },
      },
      createResponse([]) as never,
      {
        debuggerContext: {
          isEnabled: () => false,
          isPaused: () => false,
        },
        terminateExecution: async () => undefined,
        getSelectedFrame: () => ({
          evaluate: async (value: string) => {
            expression = value;
            return JSON.stringify({type: 'json', data: '10485760'});
          },
        }),
      } as never,
    );

    assert.match(expression, /"size":10485760/);
  } finally {
    await fs.rm(root, {recursive: true, force: true});
  }
});

test('evaluate_script rejects a local file larger than 10 MiB', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-script-input-'));
  const input = path.join(root, 'input.bin');
  await fs.writeFile(input, '');
  await fs.truncate(input, 10 * 1024 * 1024 + 1);

  try {
    await assert.rejects(
      evaluateScript.handler(
        {
          params: {
            function: '({localFile}) => localFile.size',
            mainWorld: true,
            confirmOverwrite: false,
            localFilePath: input,
          },
        },
        createResponse([]) as never,
        {
          debuggerContext: {
            isEnabled: () => false,
            isPaused: () => false,
          },
        } as never,
      ),
      (error: unknown) =>
        error instanceof ToolError &&
        error.code === 'INVALID_ARGUMENT' &&
        error.message.includes('10485760 bytes'),
    );
  } finally {
    await fs.rm(root, {recursive: true, force: true});
  }
});

test('evaluate_script rejects frameIndex when running and mainWorld when paused', async () => {
  await assert.rejects(
    evaluateScript.handler(
      {
        params: {
          function: '() => 1',
          frameIndex: 0,
          confirmOverwrite: false,
        },
      },
      createResponse([]) as never,
      {
        debuggerContext: {isEnabled: () => false, isPaused: () => false},
      } as never,
    ),
    (error: unknown) =>
      error instanceof ToolError && error.code === 'PRECONDITION_FAILED',
  );

  await assert.rejects(
    evaluateScript.handler(
      {
        params: {
          function: '() => 1',
          mainWorld: true,
          confirmOverwrite: false,
        },
      },
      createResponse([]) as never,
      {
        debuggerContext: {isEnabled: () => true, isPaused: () => true},
      } as never,
    ),
    (error: unknown) =>
      error instanceof ToolError && error.code === 'INVALID_ARGUMENT',
  );
});

test('evaluate_script preflight rejects existing outputFile before executing JavaScript', async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), 'mcp-script-preflight-'),
  );
  const existing = path.join(root, 'existing.json');
  await fs.writeFile(existing, '{"keep":true}');
  let evaluateCalls = 0;

  try {
    await assert.rejects(
      evaluateScript.handler(
        {
          params: {
            function:
              '() => { window.counter = (window.counter || 0) + 1; return 1; }',
            mainWorld: true,
            outputFile: existing,
            confirmOverwrite: false,
          },
        },
        createResponse([]) as never,
        {
          debuggerContext: {isEnabled: () => false, isPaused: () => false},
          getSelectedFrame: () => ({
            evaluate: async () => {
              evaluateCalls++;
              return JSON.stringify({type: 'json', data: '1'});
            },
          }),
          saveFile: async () => {
            throw new Error(
              'saveFile must not be reached when preflight rejects',
            );
          },
        } as never,
      ),
      (error: unknown) =>
        error instanceof ToolError &&
        error.code === 'CONFIRMATION_REQUIRED' &&
        error.retryable === false,
    );
    assert.equal(evaluateCalls, 0);
    assert.equal(await fs.readFile(existing, 'utf8'), '{"keep":true}');
  } finally {
    await fs.rm(root, {recursive: true, force: true});
  }
});

test('evaluate_script reports that JavaScript already executed when post-eval save fails', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-script-postsave-'));
  const outputPath = path.join(root, 'out.json');
  let evaluateCalls = 0;

  try {
    await assert.rejects(
      evaluateScript.handler(
        {
          params: {
            function: '() => ({ok: true})',
            mainWorld: true,
            outputFile: outputPath,
            confirmOverwrite: false,
          },
        },
        createResponse([]) as never,
        {
          debuggerContext: {isEnabled: () => false, isPaused: () => false},
          terminateExecution: async () => undefined,
          getSelectedFrame: () => ({
            evaluate: async () => {
              evaluateCalls++;
              return JSON.stringify({type: 'json', data: '{"ok":true}'});
            },
          }),
          saveFile: async () => {
            throw new ToolError('IO_ERROR', 'Disk full');
          },
        } as never,
      ),
      (error: unknown) =>
        error instanceof ToolError &&
        error.code === 'IO_ERROR' &&
        error.retryable === false &&
        error.message.includes('JavaScript executed successfully') &&
        error.message.includes('Side effects may have already occurred'),
    );
    assert.equal(evaluateCalls, 1);
  } finally {
    await fs.rm(root, {recursive: true, force: true});
  }
});

test(
  'evaluate_script preflight rejects read-only directory and read-only file before executing JavaScript',
  {
    skip:
      process.getuid?.() === 0
        ? 'Root ignores POSIX read-only mode bits'
        : false,
  },
  async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'mcp-script-readonly-'),
    );
    const roDir = path.join(root, 'ro-dir');
    const roFile = path.join(root, 'ro-file.json');
    await fs.mkdir(roDir, {mode: 0o555});
    await fs.writeFile(roFile, '{"keep":true}', {mode: 0o444});
    await fs.chmod(roDir, 0o555);
    await fs.chmod(roFile, 0o444);

    let evaluateCalls = 0;
    const ctx = {
      debuggerContext: {isEnabled: () => false, isPaused: () => false},
      getSelectedFrame: () => ({
        evaluate: async () => {
          evaluateCalls++;
          return JSON.stringify({type: 'json', data: '1'});
        },
      }),
      saveFile: async () => {
        throw new Error('saveFile must not be called when preflight rejects');
      },
    } as never;

    try {
      for (const [outputFile, confirmOverwrite] of [
        [path.join(roDir, 'new.json'), false],
        [roFile, true],
      ] as const) {
        await assert.rejects(
          evaluateScript.handler(
            {
              params: {
                function: '() => 1',
                mainWorld: true,
                outputFile,
                confirmOverwrite,
              },
            },
            createResponse([]) as never,
            ctx,
          ),
          {code: 'PERMISSION_DENIED', retryable: false},
        );
        assert.equal(evaluateCalls, 0);
      }
      assert.equal(await fs.readFile(roFile, 'utf8'), '{"keep":true}');
    } finally {
      await fs.chmod(roDir, 0o700).catch(() => undefined);
      await fs.chmod(roFile, 0o600).catch(() => undefined);
      await fs.rm(root, {recursive: true, force: true});
    }
  },
);

test('evaluate_script discards late results after cancellation before writing outputFile', async () => {
  const controller = new AbortController();
  let writes = 0;
  await assert.rejects(
    evaluateScript.handler(
      {
        params: {
          function: 'async () => 42',
          mainWorld: true,
          outputFile: path.join(
            os.tmpdir(),
            'cancelled-' + process.pid + '.json',
          ),
          confirmOverwrite: false,
        },
        signal: controller.signal,
      },
      createResponse([]) as never,
      {
        debuggerContext: {isEnabled: () => false},
        terminateExecution: async () => undefined,
        getSelectedFrame: () => ({
          evaluate: async () => {
            controller.abort();
            return JSON.stringify({type: 'json', data: '42'});
          },
        }),
        saveFile: async () => {
          writes++;
        },
      } as never,
    ),
    {name: 'AbortError'},
  );
  assert.equal(writes, 0);
});

test('evaluate_script returns early with paused status and skips outputFile when a breakpoint hits mid-evaluation', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-script-paused-'));
  const outputPath = path.join(root, 'should-not-write.json');
  const lines: string[] = [];
  let structured: Record<string, unknown> = {};
  let paused = false;
  let pauseListener: (() => void) | undefined;
  const evalDeferred = Promise.withResolvers<string>();
  let saveCalls = 0;

  try {
    const call = evaluateScript.handler(
      {
        params: {
          function:
            'async () => { hitBreakpoint(); await new Promise(r => setTimeout(r, 5000)); return 1; }',
          mainWorld: true,
          outputFile: outputPath,
          confirmOverwrite: false,
        },
      },
      {
        appendResponseLine(value: string) {
          lines.push(value);
        },
        setStructuredContent(value: Record<string, unknown>) {
          structured = value;
        },
      } as never,
      {
        debuggerContext: {
          isEnabled: () => true,
          isPaused: () => paused,
          onPaused: (listener: () => void) => {
            pauseListener = listener;
            return () => {
              pauseListener = undefined;
            };
          },
        },
        terminateExecution: async () => undefined,
        getSelectedFrame: () => ({
          evaluate: () => evalDeferred.promise,
        }),
        saveFile: async () => {
          saveCalls++;
          return {filename: outputPath};
        },
      } as never,
    );

    await new Promise(resolve => setTimeout(resolve, 0));
    paused = true;
    pauseListener?.();
    await call;

    assert.deepEqual(structured, {resultType: 'paused', paused: true});
    assert.match(lines.join('\n'), /paused at a breakpoint/);
    assert.match(lines.join('\n'), /outputFile was not written/);
    assert.equal(saveCalls, 0);

    // Late resolution or rejection after resume/close must not write files or crash.
    evalDeferred.reject(new Error('Target closed'));
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(saveCalls, 0);
  } finally {
    await fs.rm(root, {recursive: true, force: true});
  }
});
