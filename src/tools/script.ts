/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {isUtf8} from 'node:buffer';
import path from 'node:path';

import {
  openLocalFileReadAllowed,
  preflightLocalFileWrite,
} from '../LocalFileAccess.js';
import {zod} from '../third_party/index.js';
import {normalizeToolError, ToolError} from '../ToolError.js';
import {waitForActionOrPause} from '../utils/pauseAware.js';

import {ToolCategory} from './categories.js';
import {createToolOutputSchema, defineTool} from './ToolDefinition.js';

// Default script evaluation timeout in milliseconds (30 seconds)
const DEFAULT_SCRIPT_TIMEOUT = 30000;
const INLINE_EVAL_RESULT_LIMIT = 8192;
const MAX_LOCAL_FILE_BYTES = 10 * 1024 * 1024;
const MAX_PAUSED_LOCAL_FILE_BYTES = 512 * 1024;

interface LocalFileInput {
  path: string;
  name: string;
  size: number;
  base64: string;
  text?: string;
}

async function loadLocalFile(
  filePath: string,
  signal?: AbortSignal,
): Promise<LocalFileInput> {
  signal?.throwIfAborted();
  if (filePath.startsWith('file://')) {
    throw new ToolError(
      'INVALID_ARGUMENT',
      'localFilePath must be an absolute path, not a file:// URL.',
    );
  }

  if (filePath.startsWith('~')) {
    throw new ToolError(
      'INVALID_ARGUMENT',
      'localFilePath must be an absolute path; ~ is not expanded.',
    );
  }

  if (!path.isAbsolute(filePath)) {
    throw new ToolError(
      'INVALID_ARGUMENT',
      'localFilePath must be an absolute path.',
    );
  }

  if (/[{}[\]*?]/.test(filePath)) {
    throw new ToolError(
      'INVALID_ARGUMENT',
      'localFilePath must point to one file; globs are not supported.',
    );
  }

  let opened: Awaited<ReturnType<typeof openLocalFileReadAllowed>>;
  try {
    opened = await openLocalFileReadAllowed(filePath);
  } catch (error) {
    if (error instanceof ToolError) {
      throw error;
    }
    throw new ToolError(
      'IO_ERROR',
      `Could not resolve localFilePath: ${error instanceof Error ? error.message : String(error)}`,
      {cause: error},
    );
  }
  const {handle, resolvedPath, stat} = opened;
  let data: Buffer;
  try {
    signal?.throwIfAborted();

    if (stat.size > MAX_LOCAL_FILE_BYTES) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        `localFilePath is too large (${stat.size} bytes). Maximum supported size is ${MAX_LOCAL_FILE_BYTES} bytes.`,
      );
    }

    const buffer = Buffer.allocUnsafe(MAX_LOCAL_FILE_BYTES + 1);
    let offset = 0;
    while (offset < buffer.length) {
      signal?.throwIfAborted();
      const {bytesRead} = await handle.read(
        buffer,
        offset,
        buffer.length - offset,
        offset,
      );
      if (bytesRead === 0) {
        break;
      }
      offset += bytesRead;
    }
    if (offset > MAX_LOCAL_FILE_BYTES) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        `localFilePath exceeds the maximum supported size of ${MAX_LOCAL_FILE_BYTES} bytes.`,
      );
    }
    data = buffer.subarray(0, offset);
  } catch (error) {
    if (
      error instanceof ToolError ||
      (error instanceof Error && error.name === 'AbortError')
    ) {
      throw error;
    }
    throw new ToolError('IO_ERROR', 'Could not read localFilePath.', {
      cause: error,
    });
  } finally {
    await handle.close();
  }
  const localFile: LocalFileInput = {
    path: resolvedPath,
    name: path.basename(resolvedPath),
    size: data.length,
    base64: data.toString('base64'),
  };

  if (isUtf8(data)) {
    localFile.text = data.toString('utf8');
  }

  return localFile;
}

async function runCancellableEvaluation<T>(
  signal: AbortSignal | undefined,
  terminateExecution: () => Promise<void>,
  operation: () => Promise<T>,
): Promise<T> {
  const terminate = () => {
    void terminateExecution().catch(() => undefined);
  };
  signal?.throwIfAborted();
  signal?.addEventListener('abort', terminate, {once: true});
  try {
    return await operation();
  } finally {
    signal?.removeEventListener('abort', terminate);
  }
}

export const evaluateScript = defineTool({
  name: 'evaluate_script',
  description:
    'Evaluates a JavaScript function in the selected frame (isolated world by default, or page main world with mainWorld=true) without forcing Debugger activation, or in a paused call frame by frameIndex while execution is paused. Returns early with {resultType: "paused", paused: true} (without writing outputFile) if running execution hits a debugger breakpoint. Inline JSON results truncate at 8192 characters and binary ArrayBuffer/typed-array results require outputFile; localFilePath passes one host file (<=10 MiB running, <=512 KiB paused) as {localFile: {path, name, size, base64, text?}}. File I/O enforces --allowedRoots.',
  annotations: {
    title: 'Evaluate Script',
    category: ToolCategory.DEBUGGING,
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: true,
  },
  timeoutMs: DEFAULT_SCRIPT_TIMEOUT,
  outputSchema: createToolOutputSchema({
    resultType: zod.string().optional(),
    value: zod.unknown().optional(),
    filename: zod.string().optional(),
    byteLength: zod.number().int().optional(),
    charLength: zod.number().int().optional(),
    truncated: zod.boolean().optional(),
    paused: zod.boolean().optional(),
  }),
  schema: {
    function: zod
      .string()
      .describe(
        'JavaScript function declaration invoked by the tool (e.g. `() => document.title` or `async ({localFile}) => ...`). Must return JSON-serializable data or ArrayBuffer/typed array (requires outputFile).',
      ),
    mainWorld: zod
      .boolean()
      .optional()
      .describe(
        'Running mode only: false (default) uses isolated world; true uses page main world. Invalid while paused.',
      ),
    frameIndex: zod
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'Paused mode only: zero-based call frame index (default: 0 while paused). Invalid while running.',
      ),
    outputFile: zod
      .string()
      .optional()
      .describe(
        'Local path to write exact JSON text or raw binary bytes instead of bounded inline output. Subject to --allowedRoots.',
      ),
    confirmOverwrite: zod
      .boolean()
      .default(false)
      .describe(
        'Must be true to overwrite an existing outputFile. Invalid unless outputFile is provided.',
      ),
    localFilePath: zod
      .string()
      .optional()
      .describe(
        'Absolute path to one host file passed as {localFile} (<=10 MiB running, <=512 KiB paused). Rejects relative paths, ~, file://, globs, and directories; subject to --allowedRoots.',
      ),
  },
  handler: async (request, response, context) => {
    const {
      function: fnString,
      mainWorld,
      frameIndex,
      outputFile,
      confirmOverwrite,
      localFilePath,
    } = request.params;
    if (confirmOverwrite && !outputFile) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'confirmOverwrite requires outputFile.',
      );
    }

    const debugger_ = context.debuggerContext;
    const isPaused = debugger_.isEnabled() && debugger_.isPaused();
    if (!isPaused && frameIndex !== undefined) {
      throw new ToolError(
        'PRECONDITION_FAILED',
        'frameIndex is only valid while execution is paused.',
      );
    }
    if (isPaused && mainWorld !== undefined) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'mainWorld cannot be used while execution is paused; evaluation targets the paused call frame.',
      );
    }

    // Validate outputFile BEFORE executing potentially side-effecting JS.
    // Atomic O_EXCL / O_NOFOLLOW checks still run during context.saveFile().
    if (outputFile) {
      preflightLocalFileWrite(outputFile, {confirmOverwrite});
    }
    const localFile = localFilePath
      ? await loadLocalFile(localFilePath, request.signal)
      : undefined;

    if (localFile) {
      response.appendResponseLine(
        `Loaded local file ${localFile.path} (${localFile.size} bytes).`,
      );
    }

    request.signal?.throwIfAborted();
    const callExpression = localFile
      ? `(${fnString})(${JSON.stringify({localFile})})`
      : `(${fnString})()`;

    // Use the native getter for its cross-realm brand check. A toStringTag
    // can be spoofed, and instanceof fails for buffers from another frame.
    const binaryView = `
        let bytes;
        if (ArrayBuffer.isView(result)) {
          bytes = new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
        } else if (result !== null && typeof result === 'object') {
          let isBuffer = false;
          try {
            Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength').get.call(result);
            isBuffer = true;
          } catch {}
          if (isBuffer) bytes = new Uint8Array(result);
        }`;

    const wrapResultAsync = () => `async () => {
      try {
        const result = await ${callExpression};
        ${binaryView}
        if (bytes) {
          if (typeof FileReader !== 'undefined' && typeof Blob !== 'undefined') {
            const blob = new Blob([bytes]);
            return await new Promise((resolve) => {
              const reader = new FileReader();
              reader.onload = () => resolve(JSON.stringify({ type: 'base64', data: reader.result.split(',')[1] }));
              reader.readAsDataURL(blob);
            });
          } else {
            let binary = '';
            const chunkSize = 8192;
            for (let i = 0; i < bytes.length; i += chunkSize) {
              binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunkSize)));
            }
            return JSON.stringify({ type: 'base64', data: btoa(binary) });
          }
        }
        return JSON.stringify({ type: 'json', data: JSON.stringify(result) });
      } catch (e) {
        return JSON.stringify({ type: 'error', data: e.message || String(e) });
      }
    }`;

    const wrapPausedResult = () => `() => {
      try {
        const result = ${callExpression};
        if (result instanceof Promise) {
          return result;
        }
        ${binaryView}
        if (bytes) {
          let binary = '';
          const chunkSize = 8192;
          for (let i = 0; i < bytes.length; i += chunkSize) {
            binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunkSize)));
          }
          return JSON.stringify({ type: 'base64', data: btoa(binary) });
        }
        return JSON.stringify({ type: 'json', data: JSON.stringify(result) });
      } catch (e) {
        return JSON.stringify({ type: 'error', data: e.message || String(e) });
      }
    }`;

    const handleEvalResult = async (rawString: string) => {
      request.signal?.throwIfAborted();
      let parsed:
        | {type: 'base64' | 'error'; data: string}
        | {type: 'json'; data?: string};
      try {
        parsed = JSON.parse(rawString);
      } catch {
        parsed = {type: 'json', data: rawString};
      }

      if (parsed.type === 'error') {
        throw new ToolError(
          'CDP_ERROR',
          `Script evaluation error: ${parsed.data}`,
        );
      }

      if (outputFile) {
        const saveAfterEval = async (
          data: Uint8Array<ArrayBufferLike>,
          kind: 'binary' | 'json',
        ) => {
          try {
            request.signal?.throwIfAborted();
            return await context.saveFile(data, outputFile, {
              confirmOverwrite: request.params.confirmOverwrite,
            });
          } catch (error) {
            const normalized = normalizeToolError(error, {readOnly: false});
            throw new ToolError(
              normalized.code,
              `JavaScript executed successfully, but saving ${kind} result to ${outputFile} failed: ${normalized.message} Side effects may have already occurred; inspect page state before re-running.`,
              {cause: error, retryable: false},
            );
          }
        };

        if (parsed.type === 'base64') {
          const binaryData = Buffer.from(parsed.data, 'base64');
          const res = await saveAfterEval(binaryData, 'binary');
          response.appendResponseLine(
            `Saved binary memory dump to ${res.filename} (${binaryData.length} bytes).`,
          );
          response.setStructuredContent({
            resultType: 'binary_file',
            filename: res.filename,
            byteLength: binaryData.length,
          });
        } else {
          if (parsed.data === undefined) {
            throw new ToolError(
              'PRECONDITION_FAILED',
              'JavaScript already executed. The result serialized to undefined, which cannot be saved as JSON. No file was written. Check page state before retrying.',
              {retryable: false},
            );
          }
          const textData = new TextEncoder().encode(parsed.data);
          const res = await saveAfterEval(textData, 'json');
          response.appendResponseLine(
            `Saved JSON result to ${res.filename} (${textData.length} bytes).`,
          );
          response.setStructuredContent({
            resultType: 'json_file',
            filename: res.filename,
            byteLength: textData.length,
          });
        }
        return;
      }

      response.appendResponseLine('Script ran on page and returned:');
      if (parsed.type === 'base64') {
        const byteLength = Buffer.from(parsed.data, 'base64').length;
        response.appendResponseLine(
          `[Binary Data: ${byteLength} bytes. Use outputFile to save to disk.]`,
        );
        response.setStructuredContent({resultType: 'binary', byteLength});
      } else {
        const data = parsed.data ?? 'undefined';
        const truncated = data.length > INLINE_EVAL_RESULT_LIMIT;
        if (truncated) {
          response.appendResponseLine(
            `Result is ${data.length} chars; inline output is truncated to ${INLINE_EVAL_RESULT_LIMIT} chars. Pass outputFile to capture full output when invoking idempotent expressions.`,
          );
        }
        response.appendResponseLine('```json');
        response.appendResponseLine(
          truncated
            ? `${data.slice(0, INLINE_EVAL_RESULT_LIMIT)}... <truncated ${data.length - INLINE_EVAL_RESULT_LIMIT} chars>`
            : data,
        );
        response.appendResponseLine('```');
        let value: unknown = data;
        try {
          value = JSON.parse(data);
        } catch {
          // Keep non-JSON values as their serialized string.
        }
        response.setStructuredContent({
          resultType: 'json',
          value: truncated
            ? `${data.slice(0, INLINE_EVAL_RESULT_LIMIT)}...`
            : value,
          truncated,
          charLength: data.length,
        });
      }
    };

    if (isPaused) {
      if (localFile && localFile.size > MAX_PAUSED_LOCAL_FILE_BYTES) {
        throw new ToolError(
          'INVALID_ARGUMENT',
          `localFilePath is too large for paused call-frame evaluation (${localFile.size} bytes). Maximum supported paused size is ${MAX_PAUSED_LOCAL_FILE_BYTES} bytes.`,
        );
      }

      const pausedState = debugger_.getPausedState();
      const frameIdx = frameIndex ?? 0;
      if (frameIdx < 0 || frameIdx >= pausedState.callFrames.length) {
        throw new ToolError(
          'INVALID_ARGUMENT',
          `frameIndex ${frameIdx} is out of range (0-${pausedState.callFrames.length - 1})`,
        );
      }
      const callFrameId = pausedState.callFrames[frameIdx]?.callFrameId;
      if (callFrameId) {
        const result = await debugger_.evaluateSettledPromiseOnCallFrame(
          callFrameId,
          `(${wrapPausedResult()})()`,
        );

        request.signal?.throwIfAborted();
        if (result.exceptionDetails) {
          const errMsg =
            result.exceptionDetails.exception?.description ||
            result.exceptionDetails.text;
          throw new ToolError(
            'CDP_ERROR',
            `Script evaluation error: ${errMsg}`,
          );
        }

        if (
          result.settledPromise &&
          (result.result.subtype === 'arraybuffer' ||
            result.result.subtype === 'typedarray')
        ) {
          throw new ToolError(
            'PRECONDITION_FAILED',
            'Paused async binary results cannot be serialized safely. Resume execution or return JSON-serializable data.',
          );
        }
        const settledValue =
          result.settledPromise && result.result.objectId
            ? await debugger_.materializeRemoteObject(result.result)
            : result.result.value;
        const rawResult = result.settledPromise
          ? JSON.stringify({
              type: 'json',
              data: JSON.stringify(settledValue),
            })
          : (settledValue as string);
        await handleEvalResult(rawResult);
        return;
      }
    }

    const terminateExecution = () => context.terminateExecution();
    const frame = context.getSelectedFrame();

    const appendPausedEarlyReturn = () => {
      response.appendResponseLine(
        'Script execution paused at a breakpoint before returning.',
      );
      if (outputFile) {
        response.appendResponseLine(
          'outputFile was not written because execution paused before producing a return value.',
        );
      }
      response.appendResponseLine(
        'Use get_paused_info or evaluate_script (paused mode) to inspect state, and pause_or_resume to continue.',
      );
      response.setStructuredContent({
        resultType: 'paused',
        paused: true,
      });
    };

    if (mainWorld ?? false) {
      const outcome = await waitForActionOrPause(
        runCancellableEvaluation(
          request.signal,
          terminateExecution,
          async () => {
            // Patchright defaults evaluate() to its utility world. Its third
            // parameter selects the frame's main world directly. This preserves
            // the selected iframe execution context and avoids the CSP-blocked
            // inline <script> bridge previously used here.
            return await frame.evaluate(
              `(${wrapResultAsync()})()`,
              undefined,
              false,
            );
          },
        ),
        debugger_,
      );

      if (outcome.status === 'paused') {
        appendPausedEarlyReturn();
        return;
      }
      if (outcome.status === 'error') {
        throw outcome.error;
      }

      await handleEvalResult(outcome.value as string);
      return;
    }

    await context.waitForEventsAfterAction(async () => {
      const outcome = await waitForActionOrPause(
        runCancellableEvaluation(request.signal, terminateExecution, () =>
          frame.evaluate(`(${wrapResultAsync()})()`),
        ),
        debugger_,
      );
      if (outcome.status === 'paused') {
        appendPausedEarlyReturn();
        return;
      }
      if (outcome.status === 'error') {
        throw outcome.error;
      }
      await handleEvalResult(outcome.value as string);
    });
  },
});
