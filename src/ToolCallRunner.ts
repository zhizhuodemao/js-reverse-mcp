/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {ToolError} from './ToolError.js';

export const DEFAULT_DRAIN_TIMEOUT_MS = 2_000;

interface RunAbortableOperationOptions {
  timeoutMs: number;
  timeoutMessage: string;
  signal?: AbortSignal;
  drainTimeoutMs?: number;
}

type SettledResult<T> =
  | {status: 'fulfilled'; value: T}
  | {status: 'rejected'; reason: unknown};

function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) {
    return signal.reason;
  }
  return new Error(
    signal.reason === undefined
      ? 'Tool call was cancelled'
      : String(signal.reason),
  );
}

/**
 * Runs a tool operation with a linked cancellation signal.
 *
 * Cancellation is observable immediately by the operation, and this function
 * waits up to `drainTimeoutMs` for the underlying promise to settle so normal
 * cancellable work drains before exclusivity locks are released. If an
 * uncooperative underlying call still hangs past `drainTimeoutMs`, we fail
 * closed with a clear diagnostic rather than deadlocking the mutex forever.
 */
export async function runAbortableOperation<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  options: RunAbortableOperationOptions,
): Promise<T> {
  const controller = new AbortController();
  const externalSignal = options.signal;
  const drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;

  const abortFromExternalSignal = () => {
    controller.abort(abortError(externalSignal!));
  };
  if (externalSignal?.aborted) {
    abortFromExternalSignal();
  } else {
    externalSignal?.addEventListener('abort', abortFromExternalSignal, {
      once: true,
    });
  }

  const timeoutId = setTimeout(() => {
    controller.abort(new Error(options.timeoutMessage));
  }, options.timeoutMs);

  const settled: Promise<SettledResult<T>> = Promise.resolve()
    .then(() => {
      controller.signal.throwIfAborted();
      return operation(controller.signal);
    })
    .then(
      value => ({status: 'fulfilled', value}) as const,
      reason => ({status: 'rejected', reason}) as const,
    );

  const aborted = new Promise<'aborted'>(resolve => {
    if (controller.signal.aborted) {
      resolve('aborted');
      return;
    }
    controller.signal.addEventListener('abort', () => resolve('aborted'), {
      once: true,
    });
  });

  try {
    const first = await Promise.race([settled, aborted]);
    if (first === 'aborted' || controller.signal.aborted) {
      let drainTimerId: ReturnType<typeof setTimeout> | undefined;
      const drainTimedOut = new Promise<'drain_timeout'>(resolve => {
        drainTimerId = setTimeout(
          () => resolve('drain_timeout'),
          drainTimeoutMs,
        );
        drainTimerId.unref?.();
      });
      let finalResult: SettledResult<T> | 'drain_timeout';
      try {
        finalResult =
          first === 'aborted'
            ? await Promise.race([settled, drainTimedOut])
            : first;
      } finally {
        if (drainTimerId) {
          clearTimeout(drainTimerId);
        }
      }

      if (finalResult === 'drain_timeout') {
        const baseError = abortError(controller.signal);
        const isTimeout = /timed?\s*out|timeout/i.test(baseError.message);
        throw new ToolError(
          isTimeout ? 'TIMEOUT' : 'CANCELLED',
          `${baseError.message} (underlying browser operation did not settle within ${drainTimeoutMs}ms after cancellation; inspect current page/debugger state before continuing).`,
          {cause: baseError, retryable: false},
        );
      }

      if (
        finalResult.status === 'rejected' &&
        finalResult.reason instanceof ToolError &&
        (finalResult.reason.code === 'TIMEOUT' ||
          finalResult.reason.code === 'CANCELLED')
      ) {
        throw finalResult.reason;
      }
      throw abortError(controller.signal);
    }

    if (first.status === 'rejected') {
      throw first.reason;
    }
    return first.value;
  } finally {
    clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', abortFromExternalSignal);
  }
}
