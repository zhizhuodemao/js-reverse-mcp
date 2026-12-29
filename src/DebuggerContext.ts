/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {Protocol} from 'devtools-protocol';

import {addCdpEventListener, removeCdpEventListener} from './CdpEvents.js';
import type {CDPSession} from './third_party/index.js';
import {ToolError} from './ToolError.js';
import {createPositiveIdGenerator} from './utils/idGenerator.js';

export interface ScriptInfo {
  scriptId: string;
  url: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  hash: string;
  sourceMapURL?: string;
  hasSourceURL?: boolean;
}

export type PauseOnExceptionsState = 'none' | 'uncaught' | 'all';

export type DomBreakpointType =
  | 'subtree-modified'
  | 'attribute-modified'
  | 'node-removed';

export interface EventBreakpointInfo {
  eventName: string;
  targetName?: string;
}

export interface DomBreakpointInfo {
  id: string;
  backendNodeId: number;
  selector: string;
  index: number;
  type: DomBreakpointType;
  frameRef?: unknown;
}

export interface DomFrameScope {
  url: string;
  name: string;
  childPath: number[];
  /** True only when the debugger session is an independent OOPIF target. */
  isOwnCdpTarget: boolean;
  frameRef?: unknown;
}

export interface BreakpointInfo {
  breakpointId: string;
  url: string;
  scriptId?: string;
  lineNumber: number;
  columnNumber: number;
  condition?: string;
  isRegex?: boolean;
  /** True only for URL-backed breakpoints (Debugger.setBreakpointByUrl). */
  restorable?: boolean;
  locations: Array<{
    scriptId: string;
    lineNumber: number;
    columnNumber: number;
  }>;
}

export interface SearchMatch {
  scriptId: string;
  url: string;
  lineNumber: number;
  lineContent: string;
}

export interface SearchResult {
  query: string;
  matches: SearchMatch[];
  searchedScripts: number;
  failedScripts: number;
}

export interface CallFrame {
  callFrameId: string;
  functionName: string;
  location: {
    scriptId: string;
    lineNumber: number;
    columnNumber: number;
  };
  url: string;
  scopeChain: ScopeInfo[];
  this: RemoteObject;
}

export interface ScopeInfo {
  type:
    | 'global'
    | 'local'
    | 'with'
    | 'closure'
    | 'catch'
    | 'block'
    | 'script'
    | 'eval'
    | 'module'
    | 'wasm-expression-stack';
  object: RemoteObject;
  name?: string;
  startLocation?: {
    scriptId: string;
    lineNumber: number;
    columnNumber: number;
  };
  endLocation?: {
    scriptId: string;
    lineNumber: number;
    columnNumber: number;
  };
}

export interface RemoteObject {
  type: string;
  subtype?: string;
  className?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
  objectId?: string;
}

export interface PausedState {
  isPaused: boolean;
  reason?: string;
  callFrames: CallFrame[];
  data?: unknown;
  hitBreakpoints?: string[];
}

export interface ScopeVariable {
  name: string;
  type: string;
  value: unknown;
  description?: string;
}

export interface EvaluateResult {
  result: RemoteObject;
  settledPromise?: boolean;
  exceptionDetails?: {
    text: string;
    exception?: RemoteObject;
  };
}

/**
 * DebuggerContext manages the Chrome DevTools Protocol Debugger domain.
 * It tracks loaded scripts, manages breakpoints, and provides search functionality.
 */
export class DebuggerContext {
  #client: CDPSession | null = null;
  #scripts = new Map<string, ScriptInfo & {frameId?: string}>(); // scriptId -> info
  #urlToScripts = new Map<string, string[]>(); // url -> scriptId[]
  #breakpoints = new Map<string, BreakpointInfo>(); // breakpointId -> info
  #xhrBreakpoints = new Set<string>(); // tracked XHR breakpoint URL patterns
  #eventBreakpoints = new Map<string, EventBreakpointInfo>();
  #domBreakpoints = new Map<string, DomBreakpointInfo>();
  #nextDomBreakpointId = createPositiveIdGenerator();
  #pauseOnExceptions: PauseOnExceptionsState = 'none';
  #enabled = false;
  #pausedState: PausedState = {isPaused: false, callFrames: []};
  #pendingPauseWaiters = new Set<(reason?: Error) => void>();
  #pauseListeners = new Set<() => void>();

  /**
   * Enable the debugger and start tracking scripts.
   */
  async enable(client: CDPSession): Promise<void> {
    if (this.#enabled && this.#client === client) {
      return;
    }

    if (this.#client) {
      await this.disable({preserveBreakpoints: true});
    }

    this.#client = client;
    this.#scripts.clear();
    this.#urlToScripts.clear();

    addCdpEventListener(client, 'Page.frameNavigated', this.#onFrameNavigated);
    addCdpEventListener(client, 'Page.frameDetached', this.#onFrameDetached);
    // Listen for script parsed events
    addCdpEventListener(client, 'Debugger.scriptParsed', this.#onScriptParsed);

    // Listen for paused/resumed events
    addCdpEventListener(client, 'Debugger.paused', this.#onPaused);
    addCdpEventListener(client, 'Debugger.resumed', this.#onResumed);

    try {
      // Enable after listeners are attached because Chrome emits the existing
      // scripts as part of Debugger.enable.
      await client.send('Page.enable');
      await client.send('Debugger.enable');
      this.#enabled = true;

      // Set async call stack depth for better stack traces.
      try {
        await client.send('Debugger.setAsyncCallStackDepth', {maxDepth: 32});
      } catch {
        // Ignore errors - some older versions may not support this.
      }
    } catch (error) {
      // A failed enable must be indistinguishable from one that never started:
      // leave no listeners/client behind so the next capability request can
      // retry safely.
      removeCdpEventListener(
        client,
        'Debugger.scriptParsed',
        this.#onScriptParsed,
      );
      removeCdpEventListener(
        client,
        'Page.frameNavigated',
        this.#onFrameNavigated,
      );
      removeCdpEventListener(
        client,
        'Page.frameDetached',
        this.#onFrameDetached,
      );
      removeCdpEventListener(client, 'Debugger.paused', this.#onPaused);
      removeCdpEventListener(client, 'Debugger.resumed', this.#onResumed);
      try {
        await client.send('Debugger.disable');
      } catch {
        // Best-effort rollback for a partially enabled CDP domain.
      }
      this.#scripts.clear();
      this.#urlToScripts.clear();
      this.#pausedState = {isPaused: false, callFrames: []};
      this.#enabled = false;
      this.#client = null;
      throw error;
    }
  }

  /**
   * Disable the debugger.
   */
  async disable(options: {preserveBreakpoints?: boolean} = {}): Promise<void> {
    const cancelError = new Error('Debugger disabled while waiting to pause');
    for (const cancel of [...this.#pendingPauseWaiters]) {
      cancel(cancelError);
    }

    const client = this.#client;
    if (client) {
      removeCdpEventListener(
        client,
        'Debugger.scriptParsed',
        this.#onScriptParsed,
      );
      removeCdpEventListener(
        client,
        'Page.frameNavigated',
        this.#onFrameNavigated,
      );
      removeCdpEventListener(
        client,
        'Page.frameDetached',
        this.#onFrameDetached,
      );
      removeCdpEventListener(client, 'Debugger.paused', this.#onPaused);
      removeCdpEventListener(client, 'Debugger.resumed', this.#onResumed);

      // DOMDebugger state survives Debugger.disable on cached sessions.
      // Keep the definitions for restore, but remove the old registrations.
      await Promise.allSettled([
        ...Array.from(this.#xhrBreakpoints, url =>
          client.send('DOMDebugger.removeXHRBreakpoint', {url}),
        ),
        ...Array.from(this.#eventBreakpoints.values(), event =>
          client.send('DOMDebugger.removeEventListenerBreakpoint', event),
        ),
      ]);
      for (const id of [...this.#domBreakpoints.keys()]) {
        // Node resolution may fail if the old document has already detached.
        await this.removeDOMBreakpoint(id).catch(() => undefined);
      }
      try {
        await client.send('Debugger.disable');
      } catch {
        // Ignore errors during cleanup.
      }
    }

    this.#scripts.clear();
    this.#urlToScripts.clear();
    this.#domBreakpoints.clear();
    if (!options.preserveBreakpoints) {
      this.#breakpoints.clear();
      this.#xhrBreakpoints.clear();
      this.#eventBreakpoints.clear();
      this.#pauseOnExceptions = 'none';
    }
    this.#pausedState = {isPaused: false, callFrames: []};
    this.#enabled = false;
    this.#client = null;
  }

  /**
   * Check if debugger is enabled.
   */
  isEnabled(): boolean {
    return this.#enabled;
  }

  /**
   * Get the CDP client.
   */
  getClient(): CDPSession | null {
    return this.#client;
  }

  #onScriptParsed = (event: Protocol.Debugger.ScriptParsedEvent): void => {
    const scriptInfo: ScriptInfo = {
      scriptId: event.scriptId,
      url: event.url || '',
      startLine: event.startLine,
      startColumn: event.startColumn,
      endLine: event.endLine,
      endColumn: event.endColumn,
      hash: event.hash,
      sourceMapURL: event.sourceMapURL,
      hasSourceURL: event.hasSourceURL,
    };

    const frameId = (
      event.executionContextAuxData as {frameId?: string} | undefined
    )?.frameId;
    this.#scripts.set(
      event.scriptId,
      frameId ? {...scriptInfo, frameId} : scriptInfo,
    );

    // Index by URL for quick lookup
    if (event.url) {
      const scriptIds = this.#urlToScripts.get(event.url) || [];
      if (!scriptIds.includes(event.scriptId)) {
        scriptIds.push(event.scriptId);
        this.#urlToScripts.set(event.url, scriptIds);
      }
    }
  };

  #onPaused = (event: Protocol.Debugger.PausedEvent): void => {
    const callFrames: CallFrame[] = event.callFrames.map(frame => ({
      callFrameId: frame.callFrameId,
      functionName: frame.functionName || '<anonymous>',
      location: {
        scriptId: frame.location.scriptId,
        lineNumber: frame.location.lineNumber,
        columnNumber: frame.location.columnNumber ?? 0,
      },
      url: frame.url || '',
      scopeChain: frame.scopeChain.map(scope => ({
        type: scope.type as ScopeInfo['type'],
        object: {
          type: scope.object.type,
          subtype: scope.object.subtype,
          className: scope.object.className,
          value: scope.object.value,
          description: scope.object.description,
          objectId: scope.object.objectId,
        },
        name: scope.name,
        startLocation: scope.startLocation
          ? {
              scriptId: scope.startLocation.scriptId,
              lineNumber: scope.startLocation.lineNumber,
              columnNumber: scope.startLocation.columnNumber ?? 0,
            }
          : undefined,
        endLocation: scope.endLocation
          ? {
              scriptId: scope.endLocation.scriptId,
              lineNumber: scope.endLocation.lineNumber,
              columnNumber: scope.endLocation.columnNumber ?? 0,
            }
          : undefined,
      })),
      this: {
        type: frame.this.type,
        subtype: frame.this.subtype,
        className: frame.this.className,
        value: frame.this.value,
        description: frame.this.description,
        objectId: frame.this.objectId,
      },
    }));

    this.#pausedState = {
      isPaused: true,
      reason: event.reason,
      callFrames,
      data: event.data,
      hitBreakpoints: event.hitBreakpoints,
    };
    for (const listener of [...this.#pauseListeners]) {
      try {
        listener();
      } catch {
        // Isolate internal pause observers from CDP event handling.
      }
    }
  };

  #onResumed = (): void => {
    this.#pausedState = {isPaused: false, callFrames: []};
  };

  // ==================== Paused State Management ====================

  /**
   * Check if execution is paused.
   */
  isPaused(): boolean {
    return this.#pausedState.isPaused;
  }

  /**
   * Subscribe to future Debugger.paused transitions. Returns an unsubscribe callback.
   */
  onPaused(listener: () => void): () => void {
    this.#pauseListeners.add(listener);
    return () => {
      this.#pauseListeners.delete(listener);
    };
  }

  /**
   * Get the current paused state.
   */
  getPausedState(): PausedState {
    return this.#pausedState;
  }

  /**
   * Resume execution.
   */
  async resume(): Promise<void> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }
    if (!this.#pausedState.isPaused) {
      throw new Error('Execution is not paused');
    }
    const paused = this.#pausedState;
    await this.#client.send('Debugger.resume');
    // The command may resolve before Debugger.resumed is delivered. Do not
    // overwrite a newer pause that arrived while the command was pending.
    if (this.#pausedState === paused) this.#onResumed();
  }

  /**
   * Pause execution.
   */
  async pause(): Promise<void> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }
    await this.#client.send('Debugger.pause');
  }

  /**
   * Wait for the next Debugger.paused event after a step command.
   * Returns a cancellable handle so send failures or disable() cleanly remove
   * the listener and timer without leaving behind a delayed rejection.
   */
  #waitForPaused(timeoutMs = 10000): {
    promise: Promise<CallFrame>;
    cancel: (reason?: Error) => void;
  } {
    let cancel: (reason?: Error) => void = () => undefined;

    const promise = new Promise<CallFrame>((resolve, reject) => {
      const client = this.#client;
      if (!client) {
        reject(new Error('Debugger not enabled'));
        return;
      }

      let settled = false;

      const cleanup = () => {
        clearTimeout(timer);
        removeCdpEventListener(client, 'Debugger.paused', onPaused);
        this.#pendingPauseWaiters.delete(cancel);
      };

      const finishResolve = (frame: CallFrame) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(frame);
      };

      const finishReject = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };

      cancel = (reason?: Error) => {
        finishReject(
          reason ?? new Error('Cancelled waiting for debugger to pause'),
        );
      };

      const timer = setTimeout(() => {
        finishReject(
          new Error('Timed out waiting for debugger to pause after step'),
        );
      }, timeoutMs);

      const onPaused = (event: Protocol.Debugger.PausedEvent): void => {
        // The #onPaused handler will also fire and update #pausedState.
        // We resolve with the top frame from the event directly.
        const topFrame = event.callFrames[0];
        if (topFrame) {
          finishResolve({
            callFrameId: topFrame.callFrameId,
            functionName: topFrame.functionName || '<anonymous>',
            location: {
              scriptId: topFrame.location.scriptId,
              lineNumber: topFrame.location.lineNumber,
              columnNumber: topFrame.location.columnNumber ?? 0,
            },
            url: topFrame.url || '',
            scopeChain: [],
            this: {type: topFrame.this.type},
          });
        } else {
          finishReject(new Error('Paused with no call frames'));
        }
      };

      this.#pendingPauseWaiters.add(cancel);
      addCdpEventListener(client, 'Debugger.paused', onPaused);
    });

    return {promise, cancel};
  }

  async #performStep(
    command: 'Debugger.stepOver' | 'Debugger.stepInto' | 'Debugger.stepOut',
  ): Promise<CallFrame> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }
    if (!this.#pausedState.isPaused) {
      throw new Error('Execution is not paused');
    }
    const waiter = this.#waitForPaused();
    try {
      await this.#client.send(command);
    } catch (error) {
      waiter.cancel();
      void waiter.promise.catch(() => undefined);
      throw error;
    }
    return waiter.promise;
  }

  /**
   * Step over the next statement.
   * Returns the top call frame after pausing.
   */
  async stepOver(): Promise<CallFrame> {
    return this.#performStep('Debugger.stepOver');
  }

  /**
   * Step into the next function call.
   * Returns the top call frame after pausing.
   */
  async stepInto(): Promise<CallFrame> {
    return this.#performStep('Debugger.stepInto');
  }

  /**
   * Step out of the current function.
   * Returns the top call frame after pausing.
   */
  async stepOut(): Promise<CallFrame> {
    return this.#performStep('Debugger.stepOut');
  }

  /**
   * Get variables from a scope.
   */
  async getScopeVariables(objectId: string): Promise<ScopeVariable[]> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }

    const result = await this.#client.send('Runtime.getProperties', {
      objectId,
      ownProperties: true,
      accessorPropertiesOnly: false,
      generatePreview: true,
    });

    const variables: ScopeVariable[] = [];

    for (const prop of result.result) {
      if (prop.name === 'this') {
        continue;
      }

      const value = prop.value;
      if (!value) {
        continue;
      }

      variables.push({
        name: prop.name,
        type: value.type,
        value:
          value.subtype === 'null'
            ? null
            : (value.value ?? value.description ?? `[${value.type}]`),
        description: value.description,
      });
    }

    return variables;
  }

  /**
   * Evaluate expression on a specific call frame.
   */
  async evaluateOnCallFrame(
    callFrameId: string,
    expression: string,
    options: {
      returnByValue?: boolean;
      generatePreview?: boolean;
    } = {},
  ): Promise<EvaluateResult> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }
    if (!this.#pausedState.isPaused) {
      throw new Error('Execution is not paused');
    }

    const result = await this.#client.send('Debugger.evaluateOnCallFrame', {
      callFrameId,
      expression,
      returnByValue: options.returnByValue ?? false,
      generatePreview: options.generatePreview ?? true,
    });

    return this.#toEvaluateResult(result);
  }

  /**
   * Evaluate an async expression while paused without waiting on page progress.
   * A fulfilled/rejected Promise can be inspected immediately; a pending
   * Promise cannot settle while the JavaScript thread remains paused.
   */
  async evaluateSettledPromiseOnCallFrame(
    callFrameId: string,
    expression: string,
  ): Promise<EvaluateResult> {
    const evaluated = await this.evaluateOnCallFrame(callFrameId, expression, {
      returnByValue: false,
      generatePreview: false,
    });
    if (evaluated.exceptionDetails) {
      return {...evaluated, settledPromise: false};
    }

    const objectId = evaluated.result.objectId;
    if (!objectId || evaluated.result.subtype !== 'promise') {
      return {...evaluated, settledPromise: false};
    }
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }

    const properties = await this.#client.send('Runtime.getProperties', {
      objectId,
      ownProperties: true,
    });
    const internalProperties = properties.internalProperties ?? [];
    const promiseState = internalProperties.find(
      property => property.name === '[[PromiseState]]',
    )?.value?.value;
    if (promiseState !== 'fulfilled' && promiseState !== 'rejected') {
      throw new Error(
        'Paused async evaluation returned a pending Promise. It cannot settle while execution remains paused. Use a synchronous expression that reads the current call frame, or resume execution before evaluating async work.',
      );
    }

    // Runtime.awaitPromise waits for the page's JavaScript thread and therefore
    // deadlocks while Debugger is paused, even when the Promise is already
    // settled. V8 exposes the settled value as an internal property, which can
    // be inspected without resuming execution.
    const promiseResult = internalProperties.find(
      property => property.name === '[[PromiseResult]]',
    )?.value;
    const remoteResult = promiseResult
      ? this.#fromProtocolRemoteObject(promiseResult)
      : {type: 'undefined'};
    if (promiseState === 'rejected') {
      return {
        result: remoteResult,
        settledPromise: true,
        exceptionDetails: {
          text: 'Uncaught (in promise)',
          exception: remoteResult,
        },
      };
    }
    return {result: remoteResult, settledPromise: true};
  }

  /**
   * Convert a settled remote value to ordinary JSON-compatible data without
   * invoking user-defined getters or toJSON methods.
   */
  async materializeRemoteObject(remote: RemoteObject): Promise<unknown> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }
    return await this.#materializeRemoteObject(remote, new Set(), {
      left: 10_000,
    });
  }

  async #materializeRemoteObject(
    remote: RemoteObject,
    ancestors: Set<string>,
    budget: {left: number},
  ): Promise<unknown> {
    if (remote.value !== undefined) {
      return remote.value;
    }
    if (remote.type === 'undefined' || remote.type === 'function') {
      return undefined;
    }
    if (remote.subtype === 'null') {
      return null;
    }
    if (remote.unserializableValue) {
      if (remote.unserializableValue === 'NaN') {
        return Number.NaN;
      }
      if (remote.unserializableValue === 'Infinity') {
        return Number.POSITIVE_INFINITY;
      }
      if (remote.unserializableValue === '-Infinity') {
        return Number.NEGATIVE_INFINITY;
      }
      throw new Error(
        `Paused result ${remote.unserializableValue} is not JSON-serializable.`,
      );
    }

    const objectId = remote.objectId;
    if (!objectId) {
      return remote.description;
    }
    if (ancestors.has(objectId)) {
      throw new Error('Paused result contains a circular reference.');
    }
    if (budget.left <= 0) {
      throw new Error('Paused result contains more than 10000 properties.');
    }

    if (remote.subtype === 'date') {
      // The CDP description omits milliseconds. Read the time value without
      // allowing side effects or resuming the paused frame.
      const {result, exceptionDetails} = await this.#client!.send(
        'Runtime.callFunctionOn',
        {
          objectId,
          functionDeclaration:
            'function () { return Date.prototype.getTime.call(this); }',
          returnByValue: true,
          throwOnSideEffect: true,
        },
      );
      if (exceptionDetails || result.type !== 'number') {
        throw new Error('Could not read the paused Date value.');
      }
      return result.unserializableValue === 'NaN'
        ? null
        : new Date(result.value as number).toJSON();
    }

    ancestors.add(objectId);
    try {
      const properties = await this.#client!.send('Runtime.getProperties', {
        objectId,
        ownProperties: true,
        accessorPropertiesOnly: false,
        generatePreview: false,
      });
      const output: unknown[] | Record<string, unknown> =
        remote.subtype === 'array' ? [] : {};
      if (Array.isArray(output)) {
        // Trailing holes have no enumerable descriptor. Count holes against
        // the same budget as populated slots before allocating the array.
        const length = properties.result.find(p => p.name === 'length')?.value
          ?.value;
        if (typeof length === 'number') {
          if (length > budget.left) {
            throw new Error(
              'Paused result exceeds the 10000-item serialization limit.',
            );
          }
          output.length = length;
          const present = properties.result.filter(
            p =>
              p.enumerable &&
              /^(0|[1-9]\d*)$/.test(p.name) &&
              Number(p.name) < length,
          ).length;
          budget.left -= length - present;
        }
      }
      for (const property of properties.result) {
        if (!property.enumerable || !property.value) {
          continue;
        }
        budget.left--;
        const value = await this.#materializeRemoteObject(
          this.#fromProtocolRemoteObject(property.value),
          ancestors,
          budget,
        );
        if (Array.isArray(output) && /^(0|[1-9]\d*)$/.test(property.name)) {
          const index = Number(property.name);
          if (index >= 10_000) {
            throw new Error(
              'Paused result contains an array index beyond the 10000-item serialization limit.',
            );
          }
          output[index] = value;
        } else {
          Object.defineProperty(output, property.name, {
            value,
            enumerable: true,
            configurable: true,
            writable: true,
          });
        }
      }
      return output;
    } finally {
      ancestors.delete(objectId);
    }
  }

  /** Interrupt the currently running Runtime evaluation, if any. */
  async terminateExecution(): Promise<void> {
    await this.#client?.send('Runtime.terminateExecution');
  }

  #toEvaluateResult(result: {
    result: {
      type: string;
      subtype?: string;
      className?: string;
      value?: unknown;
      description?: string;
      objectId?: string;
    };
    exceptionDetails?: {
      text: string;
      exception?: {
        type: string;
        value?: unknown;
        description?: string;
      };
    };
  }): EvaluateResult {
    return {
      result: this.#fromProtocolRemoteObject(result.result),
      exceptionDetails: result.exceptionDetails
        ? {
            text: result.exceptionDetails.text,
            exception: result.exceptionDetails.exception
              ? {
                  type: result.exceptionDetails.exception.type,
                  value: result.exceptionDetails.exception.value,
                  description: result.exceptionDetails.exception.description,
                }
              : undefined,
          }
        : undefined,
    };
  }

  #fromProtocolRemoteObject(remote: {
    type: string;
    subtype?: string;
    className?: string;
    value?: unknown;
    unserializableValue?: string;
    description?: string;
    objectId?: string;
  }): RemoteObject {
    return {
      type: remote.type,
      subtype: remote.subtype,
      className: remote.className,
      value: remote.value,
      unserializableValue: remote.unserializableValue,
      description: remote.description,
      objectId: remote.objectId,
    };
  }

  // ==================== Script Management ====================

  /**
   * Get all loaded scripts.
   */
  getScripts(): ScriptInfo[] {
    return Array.from(this.#scripts.values());
  }

  /**
   * Get scripts by URL (exact match).
   */
  getScriptsByUrl(url: string): ScriptInfo[] {
    const scriptIds = this.#urlToScripts.get(url) || [];
    return scriptIds
      .map(id => this.#scripts.get(id))
      .filter((s): s is ScriptInfo => s !== undefined);
  }

  /**
   * Get scripts by URL pattern (partial match).
   */
  getScriptsByUrlPattern(pattern: string): ScriptInfo[] {
    const results: ScriptInfo[] = [];
    const lowerPattern = pattern.toLowerCase();

    for (const script of this.#scripts.values()) {
      if (script.url.toLowerCase().includes(lowerPattern)) {
        results.push(script);
      }
    }

    return results;
  }

  /**
   * Get script info by ID.
   */
  getScriptById(scriptId: string): ScriptInfo | undefined {
    return this.#scripts.get(scriptId);
  }

  /**
   * Get the source code of a script by URL.
   * Resolves URL to the most recent scriptId and returns both source and script info.
   */
  async getScriptSourceByUrl(
    url: string,
  ): Promise<{source: string; bytecode?: string; script: ScriptInfo}> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }

    // Try exact match first
    let scripts = this.getScriptsByUrl(url);

    // Fall back to substring match
    if (scripts.length === 0) {
      scripts = this.getScriptsByUrlPattern(url);
    }

    if (scripts.length === 0) {
      throw new ToolError(
        'NOT_FOUND',
        `No script found matching URL "${url}". Use list_scripts to see available scripts.`,
      );
    }

    // Pick the last script (most recent parse)
    const script = scripts[scripts.length - 1];
    const result = await this.getScriptSource(script.scriptId);
    return {source: result.scriptSource, bytecode: result.bytecode, script};
  }

  // Chrome can still serve source for a discarded execution context.
  #requireLiveScript(scriptId: string): ScriptInfo {
    const script = this.#scripts.get(scriptId);
    if (!script) {
      throw new ToolError(
        'NOT_FOUND',
        `Script ${scriptId} is not loaded in the selected debugger context.`,
      );
    }
    return script;
  }

  /**
   * Get the source code of a script.
   */
  async getScriptSource(
    scriptId: string,
  ): Promise<{scriptSource: string; bytecode?: string}> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }

    const script = this.#requireLiveScript(scriptId);

    try {
      const result = await this.#client.send('Debugger.getScriptSource', {
        scriptId,
      });

      return {
        scriptSource: result.scriptSource || '',
        bytecode: result.bytecode,
      };
    } catch (error) {
      if (script.url.startsWith('data:')) {
        const parts = script.url.split(',');
        if (parts.length > 1) {
          const isBase64 = parts[0].endsWith(';base64');
          const data = parts.slice(1).join(',');
          if (isBase64) {
            if (script.url.includes('wasm')) {
              return {scriptSource: '', bytecode: data};
            }
            return {
              scriptSource: Buffer.from(data, 'base64').toString('utf-8'),
            };
          } else {
            return {scriptSource: decodeURIComponent(data)};
          }
        }
      }
      throw error;
    }
  }

  /**
   * Search for a string in loaded scripts, optionally pre-filtering by a
   * case-insensitive URL substring (which excludes unnamed inline/eval scripts).
   */
  async searchInScripts(
    query: string,
    options: {
      caseSensitive?: boolean;
      isRegex?: boolean;
      urlFilter?: string;
    } = {},
  ): Promise<SearchResult> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }

    const {caseSensitive = false, isRegex = false, urlFilter} = options;
    const lowerFilter = urlFilter ? urlFilter.toLowerCase() : undefined;
    const matches: SearchMatch[] = [];
    let searchedScripts = 0;
    let failedScripts = 0;

    // Search in matching scripts
    for (const script of this.#scripts.values()) {
      if (
        lowerFilter &&
        (!script.url || !script.url.toLowerCase().includes(lowerFilter))
      ) {
        continue;
      }
      try {
        const result = await this.#client.send('Debugger.searchInContent', {
          scriptId: script.scriptId,
          query,
          caseSensitive,
          isRegex,
        });
        searchedScripts++;

        for (const match of result.result) {
          matches.push({
            scriptId: script.scriptId,
            url: script.url,
            lineNumber: match.lineNumber,
            lineContent: match.lineContent,
          });
        }
      } catch {
        // Track scripts that could not be searched (e.g., wasm or detached)
        failedScripts++;
      }
    }

    return {query, matches, searchedScripts, failedScripts};
  }

  #onFrameDetached = ({frameId}: Protocol.Page.FrameDetachedEvent): void => {
    this.#forgetScripts(frameId);
  };

  #onFrameNavigated = ({frame}: Protocol.Page.FrameNavigatedEvent): void => {
    // Unlike Playwright framenavigated, this event excludes same-document
    // history changes. It precedes scriptParsed, including pauses during load.
    if (!frame.parentId) {
      this.#forgetScripts();
      this.#domBreakpoints.clear();
    } else {
      this.#forgetScripts(frame.id);
      // Chrome resets DOMDebugger even for surviving nodes in other frames.
      void this.pruneStaleDOMBreakpoints(true);
    }
  };

  #forgetScripts(frameId?: string): void {
    if (!frameId) {
      this.#scripts.clear();
      this.#urlToScripts.clear();
    } else {
      for (const [id, script] of this.#scripts) {
        if (script.frameId !== frameId) continue;
        this.#scripts.delete(id);
        const ids = this.#urlToScripts.get(script.url);
        if (!ids) continue;
        const live = ids.filter(other => other !== id);
        if (live.length) this.#urlToScripts.set(script.url, live);
        else this.#urlToScripts.delete(script.url);
      }
    }
    for (const [id, bp] of this.#breakpoints) {
      if (
        (bp.restorable === false || !bp.url) &&
        (!bp.scriptId || !this.#scripts.has(bp.scriptId))
      ) {
        this.#breakpoints.delete(id);
      }
    }
  }

  /**
   * Verifies every tracked DOM breakpoint against Chrome's live DOM backend
   * nodes and prunes entries whose document reloaded or whose node was
   * detached. Live nodes (e.g. after SPA pushState or failed nav) are kept.
   */
  async pruneStaleDOMBreakpoints(rearm = false): Promise<void> {
    const client = this.#client;
    if (!client || this.#domBreakpoints.size === 0) {
      return;
    }
    const entries = [...this.#domBreakpoints];
    try {
      await client.send('DOM.enable');
      await client.send('DOM.getDocument', {depth: 0});
    } catch {
      return;
    }
    for (const [id, entry] of entries) {
      try {
        const pushed = (await client.send(
          'DOM.pushNodesByBackendIdsToFrontend',
          {backendNodeIds: [entry.backendNodeId]},
        )) as {nodeIds?: number[]};
        const nodeId = pushed?.nodeIds?.[0] ?? 0;
        if (this.#client !== client || this.#domBreakpoints.get(id) !== entry)
          continue;
        if (rearm && nodeId > 0) {
          await client.send('DOMDebugger.setDOMBreakpoint', {
            nodeId,
            type: entry.type,
          });
        }
        if (nodeId <= 0) {
          this.#domBreakpoints.delete(id);
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (/No node|Could not find node|Could not resolve/i.test(msg)) {
          this.#domBreakpoints.delete(id);
        }
      }
    }
  }

  clearDOMBreakpoints(): void {
    this.#domBreakpoints.clear();
  }

  clearDOMBreakpointsForFrame(frameRef: unknown): void {
    for (const [id, bp] of this.#domBreakpoints) {
      if (bp.frameRef === frameRef) {
        this.#domBreakpoints.delete(id);
      }
    }
  }

  /**
   * Re-set all breakpoints from the stored definitions via CDP.
   * Called after debugger re-enable to restore breakpoints that
   * were wiped by Debugger.disable.
   */
  async restoreBreakpoints(breakpoints: BreakpointInfo[]): Promise<void> {
    if (!this.#client) {
      return;
    }

    // The IDs belong to the previous Debugger session. Replace them with the
    // IDs returned by the new session instead of retaining stale entries.
    this.#breakpoints.clear();

    for (const bp of breakpoints) {
      if (bp.restorable === false || !bp.url) {
        // ScriptId-bound or inline/eval breakpoints cannot be restored across
        // navigation or debugger session rebuilds.
        continue;
      }
      try {
        const params: Protocol.Debugger.SetBreakpointByUrlRequest = {
          lineNumber: bp.lineNumber,
          columnNumber: bp.columnNumber,
        };
        if (bp.isRegex) {
          params.urlRegex = bp.url;
        } else {
          params.url = bp.url;
        }
        if (bp.condition) {
          params.condition = bp.condition;
        }

        const result = await this.#client.send(
          'Debugger.setBreakpointByUrl',
          params,
        );

        const restoredInfo: BreakpointInfo = {
          breakpointId: result.breakpointId,
          url: bp.url,
          lineNumber: bp.lineNumber,
          columnNumber: bp.columnNumber,
          condition: bp.condition,
          isRegex: bp.isRegex,
          locations: result.locations.map(
            (loc: Protocol.Debugger.Location) => ({
              scriptId: loc.scriptId,
              lineNumber: loc.lineNumber,
              columnNumber: loc.columnNumber ?? 0,
            }),
          ),
        };

        this.#breakpoints.set(result.breakpointId, restoredInfo);
      } catch {
        // Skip breakpoints that fail to restore
      }
    }
  }

  // ==================== XHR Breakpoint Management ====================

  /**
   * Set an XHR/Fetch breakpoint and track it for restoration after navigation.
   */
  async setXHRBreakpoint(url: string): Promise<void> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }
    await this.#client.send('DOMDebugger.setXHRBreakpoint', {url});
    this.#xhrBreakpoints.add(url);
  }

  /**
   * Remove an XHR/Fetch breakpoint.
   */
  async removeXHRBreakpoint(url: string): Promise<void> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }
    await this.#client.send('DOMDebugger.removeXHRBreakpoint', {url});
    this.#xhrBreakpoints.delete(url);
  }

  /**
   * Get all tracked XHR breakpoint URL patterns.
   */
  getXHRBreakpoints(): string[] {
    return Array.from(this.#xhrBreakpoints);
  }

  /**
   * Re-set all XHR breakpoints via CDP.
   * Called after navigation since Chrome resets DOMDebugger state.
   */
  async restoreXHRBreakpoints(): Promise<void> {
    if (!this.#client) {
      return;
    }
    for (const url of this.#xhrBreakpoints) {
      try {
        await this.#client.send('DOMDebugger.setXHRBreakpoint', {url});
      } catch {
        // Skip breakpoints that fail to restore
      }
    }
  }

  // ==================== Exception, Event & DOM Breakpoints ====================

  async setPauseOnExceptions(state: PauseOnExceptionsState): Promise<void> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }
    await this.#client.send('Debugger.setPauseOnExceptions', {state});
    this.#pauseOnExceptions = state;
  }

  getPauseOnExceptions(): PauseOnExceptionsState {
    return this.#pauseOnExceptions;
  }

  async restorePauseOnExceptions(): Promise<void> {
    if (!this.#client || this.#pauseOnExceptions === 'none') {
      return;
    }
    try {
      await this.#client.send('Debugger.setPauseOnExceptions', {
        state: this.#pauseOnExceptions,
      });
    } catch {
      // Best-effort restore across navigation/reinit.
    }
  }

  #eventBreakpointKey(eventName: string, targetName?: string): string {
    return `${eventName}\u0000${targetName ?? ''}`;
  }

  async setEventListenerBreakpoint(
    eventName: string,
    targetName?: string,
  ): Promise<EventBreakpointInfo> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }
    const params: Protocol.DOMDebugger.SetEventListenerBreakpointRequest = {
      eventName,
      ...(targetName ? {targetName} : {}),
    };
    await this.#client.send('DOMDebugger.setEventListenerBreakpoint', params);
    const info: EventBreakpointInfo = targetName
      ? {eventName, targetName}
      : {eventName};
    this.#eventBreakpoints.set(
      this.#eventBreakpointKey(eventName, targetName),
      info,
    );
    return info;
  }

  async removeEventListenerBreakpoint(
    eventName: string,
    targetName?: string,
  ): Promise<void> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }
    const params: Protocol.DOMDebugger.RemoveEventListenerBreakpointRequest = {
      eventName,
      ...(targetName ? {targetName} : {}),
    };
    await this.#client.send(
      'DOMDebugger.removeEventListenerBreakpoint',
      params,
    );
    this.#eventBreakpoints.delete(
      this.#eventBreakpointKey(eventName, targetName),
    );
  }

  getEventListenerBreakpoints(): EventBreakpointInfo[] {
    return Array.from(this.#eventBreakpoints.values());
  }

  async restoreEventListenerBreakpoints(): Promise<void> {
    if (!this.#client) {
      return;
    }
    for (const bp of this.#eventBreakpoints.values()) {
      try {
        await this.#client.send('DOMDebugger.setEventListenerBreakpoint', {
          eventName: bp.eventName,
          ...(bp.targetName ? {targetName: bp.targetName} : {}),
        });
      } catch {
        // Skip breakpoints that fail to restore.
      }
    }
  }

  async #resolveDomDocumentRootNodeId(
    frameScope?: DomFrameScope,
  ): Promise<number> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }
    const doc = (await this.#client.send('DOM.getDocument', {
      depth: 0,
    })) as {root: {nodeId: number}};
    if (!frameScope || frameScope.isOwnCdpTarget) {
      // Main frame OR independent OOPIF target: the session's root document IS
      // the selected frame's own document — even if it embeds nested iframes or
      // shares the exact same URL as its parent page.
      return doc.root.nodeId;
    }

    interface FrameTreeNode {
      frame: {id: string; url: string; name?: string};
      childFrames?: FrameTreeNode[];
    }
    const treeResp = (await this.#client.send('Page.getFrameTree')) as {
      frameTree: FrameTreeNode;
    };
    const rootTree = treeResp.frameTree;
    // CDP reports the fragment separately in urlFragment.
    const documentUrl = frameScope.url.split('#', 1)[0];

    let targetNode: FrameTreeNode | undefined = rootTree;
    for (const childIdx of frameScope.childPath) {
      targetNode = targetNode?.childFrames?.[childIdx];
    }
    if (
      !targetNode ||
      targetNode === rootTree ||
      (documentUrl && targetNode.frame.url !== documentUrl)
    ) {
      // Fallback: breadth-first search by exact (url, name) if frame order shifted.
      const queue: FrameTreeNode[] = [...(rootTree.childFrames ?? [])];
      targetNode = undefined;
      while (queue.length > 0) {
        const candidate = queue.shift()!;
        if (
          candidate.frame.url === documentUrl &&
          (candidate.frame.name ?? '') === frameScope.name
        ) {
          targetNode = candidate;
          break;
        }
        if (candidate.childFrames) {
          queue.push(...candidate.childFrames);
        }
      }
    }

    if (!targetNode) {
      throw new ToolError(
        'CONFLICT',
        'Could not resolve the selected iframe document in the current debugger session.',
        {retryable: true},
      );
    }

    const owner = (await this.#client.send('DOM.getFrameOwner', {
      frameId: targetNode.frame.id,
    })) as {backendNodeId?: number; nodeId?: number};
    if (!owner.backendNodeId && !owner.nodeId) {
      throw new ToolError(
        'CONFLICT',
        'Could not resolve owner node for the selected iframe.',
        {retryable: true},
      );
    }
    const described = (await this.#client.send('DOM.describeNode', {
      ...(owner.backendNodeId
        ? {backendNodeId: owner.backendNodeId}
        : {nodeId: owner.nodeId}),
      depth: 1,
    })) as {
      node?: {contentDocument?: {backendNodeId?: number; nodeId?: number}};
    };
    const contentDoc = described.node?.contentDocument;
    if (!contentDoc?.backendNodeId) {
      throw new ToolError(
        'CONFLICT',
        'The selected iframe does not expose an accessible contentDocument in this debugger session.',
      );
    }
    const pushed = (await this.#client.send(
      'DOM.pushNodesByBackendIdsToFrontend',
      {backendNodeIds: [contentDoc.backendNodeId]},
    )) as {nodeIds: number[]};
    const iframeDocNodeId = pushed.nodeIds[0];
    if (!iframeDocNodeId) {
      throw new ToolError(
        'CONFLICT',
        'Failed to materialize the selected iframe document node.',
        {retryable: true},
      );
    }
    return iframeDocNodeId;
  }

  async setDOMBreakpoint(
    selector: string,
    type: DomBreakpointType,
    explicitIndex?: number,
    frameScope?: DomFrameScope,
  ): Promise<{breakpoint: DomBreakpointInfo; matchedCount: number}> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }

    await this.#client.send('DOM.enable');
    const rootNodeId = await this.#resolveDomDocumentRootNodeId(frameScope);
    const queried = (await this.#client.send('DOM.querySelectorAll', {
      nodeId: rootNodeId,
      selector,
    })) as {nodeIds: number[]};

    const count = queried.nodeIds.length;
    if (count === 0) {
      throw new ToolError(
        'NOT_FOUND',
        `No element matches selector: ${selector}`,
      );
    }
    if (explicitIndex === undefined && count !== 1) {
      throw new ToolError(
        'CONFLICT',
        `Selector matched ${count} elements. Pass index explicitly to choose one.`,
      );
    }
    const index = explicitIndex ?? 0;
    if (index >= count) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        `index ${index} is out of range for ${count} matched elements.`,
      );
    }

    const nodeId = queried.nodeIds[index]!;
    const described = (await this.#client.send('DOM.describeNode', {
      nodeId,
    })) as {node: {backendNodeId: number}};
    const backendNodeId = described.node.backendNodeId;

    // Deduplicate by document-stable backendNodeId (not volatile nodeId, which
    // Chromium invalidates on every DOM.getDocument call).
    for (const existing of this.#domBreakpoints.values()) {
      if (existing.backendNodeId === backendNodeId && existing.type === type) {
        return {breakpoint: existing, matchedCount: count};
      }
    }

    await this.#client.send('DOMDebugger.setDOMBreakpoint', {nodeId, type});

    const id = `dom-${this.#nextDomBreakpointId()}`;
    const breakpoint: DomBreakpointInfo = {
      id,
      backendNodeId,
      selector,
      index,
      type,
      ...(frameScope?.frameRef !== undefined
        ? {frameRef: frameScope.frameRef}
        : {}),
    };
    this.#domBreakpoints.set(id, breakpoint);
    return {breakpoint, matchedCount: count};
  }

  async removeDOMBreakpoint(id: string): Promise<DomBreakpointInfo> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }
    const entry = this.#domBreakpoints.get(id);
    if (!entry) {
      throw new ToolError('NOT_FOUND', `DOM breakpoint "${id}" was not found.`);
    }

    await this.#client.send('DOM.enable');
    await this.#client.send('DOM.getDocument', {depth: 0});

    let freshNodeId = 0;
    try {
      const pushed = (await this.#client.send(
        'DOM.pushNodesByBackendIdsToFrontend',
        {backendNodeIds: [entry.backendNodeId]},
      )) as {nodeIds: number[]};
      freshNodeId = pushed.nodeIds[0] ?? 0;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (!/No node|Could not find node/i.test(msg)) {
        throw error;
      }
    }

    if (freshNodeId > 0) {
      // Do NOT swallow errors when the node is still alive — otherwise the
      // browser keeps pausing while MCP claims the breakpoint was removed.
      await this.#client.send('DOMDebugger.removeDOMBreakpoint', {
        nodeId: freshNodeId,
        type: entry.type,
      });
    }

    this.#domBreakpoints.delete(id);
    return entry;
  }

  getDOMBreakpoints(): DomBreakpointInfo[] {
    return Array.from(this.#domBreakpoints.values());
  }

  // ==================== Breakpoint Management ====================

  /**
   * Set a breakpoint by URL.
   */
  async setBreakpoint(
    url: string,
    lineNumber: number,
    columnNumber = 0,
    condition?: string,
  ): Promise<BreakpointInfo> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }

    const params: Protocol.Debugger.SetBreakpointByUrlRequest = {
      url,
      lineNumber,
      columnNumber,
    };

    if (condition) {
      params.condition = condition;
    }

    const result = await this.#client.send(
      'Debugger.setBreakpointByUrl',
      params,
    );

    const breakpointInfo: BreakpointInfo = {
      breakpointId: result.breakpointId,
      url,
      lineNumber,
      columnNumber,
      condition,
      restorable: true,
      locations: result.locations.map((loc: Protocol.Debugger.Location) => ({
        scriptId: loc.scriptId,
        lineNumber: loc.lineNumber,
        columnNumber: loc.columnNumber ?? 0,
      })),
    };

    this.#breakpoints.set(result.breakpointId, breakpointInfo);

    return breakpointInfo;
  }

  /**
   * Set a breakpoint by debugger-context scriptId (supports inline/eval/VM scripts).
   */
  async setBreakpointByScriptId(
    scriptId: string,
    lineNumber: number,
    columnNumber = 0,
    condition?: string,
  ): Promise<BreakpointInfo> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }

    const script = this.#requireLiveScript(scriptId);
    const params: Protocol.Debugger.SetBreakpointRequest = {
      location: {
        scriptId,
        lineNumber,
        columnNumber,
      },
    };
    if (condition) {
      params.condition = condition;
    }

    const result = await this.#client.send('Debugger.setBreakpoint', params);
    const actual = result.actualLocation;

    const breakpointInfo: BreakpointInfo = {
      breakpointId: result.breakpointId,
      url: script.url,
      scriptId,
      lineNumber: actual.lineNumber,
      columnNumber: actual.columnNumber ?? 0,
      condition,
      restorable: false,
      locations: [
        {
          scriptId: actual.scriptId,
          lineNumber: actual.lineNumber,
          columnNumber: actual.columnNumber ?? 0,
        },
      ],
    };

    this.#breakpoints.set(result.breakpointId, breakpointInfo);

    return breakpointInfo;
  }

  /**
   * Set a breakpoint by URL regex pattern.
   */
  async setBreakpointByUrlRegex(
    urlRegex: string,
    lineNumber: number,
    columnNumber = 0,
    condition?: string,
  ): Promise<BreakpointInfo> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }

    const params: Protocol.Debugger.SetBreakpointByUrlRequest = {
      urlRegex,
      lineNumber,
      columnNumber,
    };

    if (condition) {
      params.condition = condition;
    }

    const result = await this.#client.send(
      'Debugger.setBreakpointByUrl',
      params,
    );

    const breakpointInfo: BreakpointInfo = {
      breakpointId: result.breakpointId,
      url: urlRegex, // Store the regex as the URL
      lineNumber,
      columnNumber,
      condition,
      isRegex: true,
      locations: result.locations.map((loc: Protocol.Debugger.Location) => ({
        scriptId: loc.scriptId,
        lineNumber: loc.lineNumber,
        columnNumber: loc.columnNumber ?? 0,
      })),
    };

    this.#breakpoints.set(result.breakpointId, breakpointInfo);

    return breakpointInfo;
  }

  /**
   * Remove a breakpoint.
   */
  async removeBreakpoint(breakpointId: string): Promise<void> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }

    await this.#client.send('Debugger.removeBreakpoint', {breakpointId});
    this.#breakpoints.delete(breakpointId);
  }

  /**
   * Remove all breakpoints (code, XHR, event listener, DOM) and reset pauseOnExceptions.
   */
  async removeAllBreakpoints(): Promise<{
    removedCode: number;
    removedXHR: number;
    removedEvent: number;
    removedDOM: number;
    resetExceptions: boolean;
    failedCode: string[];
    failedXHR: string[];
    failedEvent: string[];
    failedDOM: string[];
  }> {
    if (!this.#client) {
      throw new Error('Debugger not enabled');
    }

    const breakpointIds = Array.from(this.#breakpoints.keys());
    let removedCode = 0;
    const failedCode: string[] = [];
    for (const breakpointId of breakpointIds) {
      try {
        await this.removeBreakpoint(breakpointId);
        removedCode++;
      } catch {
        failedCode.push(breakpointId);
      }
    }

    const xhrUrls = Array.from(this.#xhrBreakpoints);
    let removedXHR = 0;
    const failedXHR: string[] = [];
    for (const url of xhrUrls) {
      try {
        await this.removeXHRBreakpoint(url);
        removedXHR++;
      } catch {
        failedXHR.push(url);
      }
    }

    const eventBps = Array.from(this.#eventBreakpoints.values());
    let removedEvent = 0;
    const failedEvent: string[] = [];
    for (const bp of eventBps) {
      try {
        await this.removeEventListenerBreakpoint(bp.eventName, bp.targetName);
        removedEvent++;
      } catch {
        failedEvent.push(
          bp.targetName ? `${bp.eventName}@${bp.targetName}` : bp.eventName,
        );
      }
    }

    const domIds = Array.from(this.#domBreakpoints.keys());
    let removedDOM = 0;
    const failedDOM: string[] = [];
    for (const id of domIds) {
      try {
        await this.removeDOMBreakpoint(id);
        removedDOM++;
      } catch {
        failedDOM.push(id);
      }
    }

    let resetExceptions = false;
    if (this.#pauseOnExceptions !== 'none') {
      try {
        await this.setPauseOnExceptions('none');
        resetExceptions = true;
      } catch {
        // Best-effort reset.
      }
    }

    return {
      removedCode,
      removedXHR,
      removedEvent,
      removedDOM,
      resetExceptions,
      failedCode,
      failedXHR,
      failedEvent,
      failedDOM,
    };
  }

  /**
   * Get all active breakpoints.
   */
  getBreakpoints(): BreakpointInfo[] {
    return Array.from(this.#breakpoints.values());
  }

  /**
   * Get breakpoint by ID.
   */
  getBreakpointById(breakpointId: string): BreakpointInfo | undefined {
    return this.#breakpoints.get(breakpointId);
  }
}
