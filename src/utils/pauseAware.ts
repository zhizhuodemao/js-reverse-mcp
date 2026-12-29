/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

const PAUSE_POLL_INTERVAL_MS = 50;

export type PauseAwareResult<T = unknown> =
  | {status: 'completed'; value: T}
  | {status: 'paused'}
  | {status: 'error'; error: unknown};

export interface PauseStateReader {
  isEnabled(): boolean;
  isPaused(): boolean;
  onPaused?(listener: () => void): () => void;
}

function unrefDelay(ms: number): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/**
 * Races an async browser action against the CDP debugger entering a paused
 * state. Always attaches a rejection handler to `action` so a late failure
 * after an early `{status: 'paused'}` return never becomes an unhandled
 * promise rejection.
 */
export async function waitForActionOrPause<T>(
  action: Promise<T>,
  debugger_?: PauseStateReader,
): Promise<PauseAwareResult<T>> {
  const actionResult = action.then(
    value => ({status: 'completed', value}) as const,
    error => ({status: 'error', error}) as const,
  );

  if (!debugger_ || !debugger_.isEnabled()) {
    return actionResult;
  }

  if (debugger_.isPaused()) {
    return {status: 'paused'};
  }

  if (typeof debugger_.onPaused === 'function') {
    let unsubscribe: (() => void) | undefined;
    const pauseResult = new Promise<PauseAwareResult<T>>(resolve => {
      unsubscribe = debugger_.onPaused!(() => {
        resolve({status: 'paused'});
      });
      if (debugger_.isPaused()) {
        resolve({status: 'paused'});
      }
    });
    try {
      return await Promise.race([actionResult, pauseResult]);
    } finally {
      unsubscribe?.();
    }
  }

  let stopped = false;
  const pauseResult = (async (): Promise<PauseAwareResult<T>> => {
    while (!stopped) {
      if (debugger_.isPaused()) {
        return {status: 'paused'};
      }
      await unrefDelay(PAUSE_POLL_INTERVAL_MS);
    }
    return {status: 'completed', value: undefined as T};
  })();

  const result = await Promise.race([actionResult, pauseResult]);
  stopped = true;
  return result;
}
