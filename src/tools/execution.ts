/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {zod} from '../third_party/index.js';
import {ToolError} from '../ToolError.js';

import {ToolCategory} from './categories.js';
import {
  appendStepSummary,
  requireDebuggerEnabled,
  throwToolFailure,
} from './debuggerHelpers.js';
import {createToolOutputSchema, defineTool} from './ToolDefinition.js';

/**
 * Get the call stack (initiator) for a network request.
 */
export const getRequestInitiator = defineTool({
  name: 'get_request_initiator',
  description:
    'Non-pausing first action for tracing which JavaScript initiated a retained HTTP request when CDP initiator evidence was active. Pass the reqid from list_network_requests; because initiator capture starts lazily and is not retroactive, an older request may have no stack—in that case reproduce the action and inspect the new reqid, or set break_on_xhr before reproduction when runtime values are required. If the captured stack identifies the code, inspect its URL/location with get_script_source. If arguments, locals, or a dynamically built payload are still needed, use break_on_xhr, reproduce, then call get_paused_info or evaluate_script before stepping or resuming. This tool only reads retained evidence and does not pause or reproduce the request.',
  annotations: {
    title: 'Get Request Initiator',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: true,
  },
  capabilities: ['network'],
  outputSchema: createToolOutputSchema({
    requestId: zod.number().int().positive(),
    requestUrl: zod.string().optional(),
    initiator: zod.record(zod.string(), zod.unknown()).nullable(),
  }),
  schema: {
    requestId: zod
      .number()
      .int()
      .positive()
      .describe(
        'Numeric reqid returned by list_network_requests, not a raw CDP request ID. It survives navigation while retained, but becomes stale after FIFO eviction or clear_network_requests; list requests again if needed.',
      ),
  },
  handler: async (request, response, context) => {
    const {requestId} = request.params;

    try {
      let httpRequest: ReturnType<typeof context.getNetworkRequestById>;
      try {
        httpRequest = context.getNetworkRequestById(requestId);
      } catch (error) {
        throw new ToolError(
          'NOT_FOUND',
          `Network request ${requestId} is no longer retained. List network requests and use a current reqid.`,
          {cause: error},
        );
      }
      const initiator = context.getRequestInitiator(httpRequest);

      if (!initiator) {
        response.appendResponseLine(
          `No initiator information found for request ${requestId}.`,
        );
        response.appendResponseLine(
          'This might be a navigation request or the initiator was not captured.',
        );
        response.appendResponseLine(
          'Initiator capture is not retroactive. Reproduce the action now and inspect its new reqid; set break_on_xhr before reproduction if runtime values are required.',
        );
        response.setStructuredContent({requestId, initiator: null});
        return;
      }

      response.appendResponseLine(
        `Request initiator for ${httpRequest.url()}:\n`,
      );
      response.appendResponseLine(`Type: ${initiator.type}`);

      if (initiator.url) {
        response.appendResponseLine(`URL: ${initiator.url}`);
      }
      if (initiator.lineNumber !== undefined) {
        response.appendResponseLine(`Line: ${initiator.lineNumber + 1}`);
      }
      if (initiator.columnNumber !== undefined) {
        response.appendResponseLine(`Column: ${initiator.columnNumber}`);
      }

      if (initiator.stack && initiator.stack.callFrames.length > 0) {
        response.appendResponseLine('\nCall Stack:');
        for (let i = 0; i < initiator.stack.callFrames.length; i++) {
          const frame = initiator.stack.callFrames[i];
          const functionName = frame.functionName || '(anonymous)';
          const location = frame.url
            ? `${frame.url}:${frame.lineNumber + 1}:${frame.columnNumber}`
            : `script ${frame.scriptId}:${frame.lineNumber + 1}:${frame.columnNumber}`;
          response.appendResponseLine(
            `  ${i + 1}. ${functionName} @ ${location}`,
          );
        }

        // Include parent stack if available (for async calls)
        if (
          initiator.stack.parent &&
          initiator.stack.parent.callFrames.length > 0
        ) {
          response.appendResponseLine('\nAsync Parent Stack:');
          for (let i = 0; i < initiator.stack.parent.callFrames.length; i++) {
            const frame = initiator.stack.parent.callFrames[i];
            const functionName = frame.functionName || '(anonymous)';
            const location = frame.url
              ? `${frame.url}:${frame.lineNumber + 1}:${frame.columnNumber}`
              : `script ${frame.scriptId}:${frame.lineNumber + 1}:${frame.columnNumber}`;
            response.appendResponseLine(
              `  ${i + 1}. ${functionName} @ ${location}`,
            );
          }
        }
      }
      response.setStructuredContent({
        requestId,
        requestUrl: httpRequest.url(),
        initiator,
      });
    } catch (error) {
      throwToolFailure('CDP_ERROR', 'Failed to get request initiator', error);
    }
  },
});

/**
 * Get the current paused state and debug information.
 */
export const getPausedInfo = defineTool({
  name: 'get_paused_info',
  description:
    'Inspects the current call stack, source locations, and selected call-frame scopes after a code/XHR breakpoint or explicit pause has stopped execution. It neither creates a pause nor resumes one. Returned frameIndex values and callFrameIds belong only to the current pause and expire after any step or resume; use evaluate_script with frameIndex for a focused expression, then step or pause_or_resume(action="resume").',
  annotations: {
    title: 'Get Paused Info',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: true,
  },
  capabilities: ['debugger'],
  outputSchema: createToolOutputSchema({
    paused: zod.boolean(),
    reason: zod.string().nullable(),
    hitBreakpoints: zod.array(zod.string()),
    callFrames: zod.array(zod.record(zod.string(), zod.unknown())),
    scopes: zod
      .array(
        zod.object({
          name: zod.string(),
          type: zod.string(),
          variables: zod.array(
            zod.object({
              name: zod.string(),
              type: zod.string(),
              value: zod.string(),
              truncated: zod.boolean(),
            }),
          ),
          omittedCount: zod.number().int(),
          error: zod.string().optional(),
        }),
      )
      .optional(),
  }),
  schema: {
    includeScopes: zod
      .boolean()
      .optional()
      .default(true)
      .describe(
        'Include bounded variables from the selected call frame (default: true). Set false to return only the call stack and pause metadata.',
      ),
    maxScopeDepth: zod
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        'Scope depth for frameIndex (default: 2 when includeScopes=true): 1=local, 2=+closure, 3+=other non-global scopes. Invalid when includeScopes=false.',
      ),
    frameIndex: zod
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'Zero-based call frame index whose scopes are read (default: 0 when includeScopes=true). Invalid when includeScopes=false.',
      ),
  },
  handler: async (request, response, context) => {
    if (
      !request.params.includeScopes &&
      (request.params.maxScopeDepth !== undefined ||
        request.params.frameIndex !== undefined)
    ) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'maxScopeDepth and frameIndex are only valid when includeScopes=true.',
      );
    }

    const debugger_ = context.debuggerContext;

    requireDebuggerEnabled(debugger_);

    const pausedState = debugger_.getPausedState();

    if (!pausedState.isPaused) {
      response.appendResponseLine('Execution is not paused (running).');
      response.setStructuredContent({
        paused: false,
        reason: null,
        hitBreakpoints: [],
        callFrames: [],
      });
      return;
    }

    response.appendResponseLine('## Execution Paused\n');

    if (pausedState.reason) {
      response.appendResponseLine(`Reason: ${pausedState.reason}`);
    }

    if (pausedState.hitBreakpoints && pausedState.hitBreakpoints.length > 0) {
      response.appendResponseLine(
        `Hit breakpoints: ${pausedState.hitBreakpoints.join(', ')}`,
      );
    }

    response.appendResponseLine('\n### Call Stack');

    for (let i = 0; i < pausedState.callFrames.length; i++) {
      const frame = pausedState.callFrames[i];
      const script = debugger_.getScriptById(frame.location.scriptId);
      const url =
        script?.url || frame.url || `script:${frame.location.scriptId}`;
      const location = `${url}:${frame.location.lineNumber + 1}:${frame.location.columnNumber}`;
      response.appendResponseLine(
        `  ${i}. ${frame.functionName} @ ${location}`,
      );
    }

    const structuredScopes: Array<{
      name: string;
      type: string;
      variables: Array<{
        name: string;
        type: string;
        value: string;
        truncated: boolean;
      }>;
      omittedCount: number;
      error?: string;
    }> = [];

    // Include scope variables if requested
    if (request.params.includeScopes && pausedState.callFrames.length > 0) {
      const frameIndex = request.params.frameIndex ?? 0;
      if (frameIndex < 0 || frameIndex >= pausedState.callFrames.length) {
        throw new ToolError(
          'INVALID_ARGUMENT',
          `frameIndex ${frameIndex} is out of range (0-${pausedState.callFrames.length - 1}).`,
        );
      }
      const selectedFrame = pausedState.callFrames[frameIndex];
      response.appendResponseLine(
        `\n### Scope Variables (frame ${frameIndex}: ${selectedFrame.functionName || '<anonymous>'})`,
      );

      const maxDepth = request.params.maxScopeDepth ?? 2;
      // Scope priority: local(1) > closure(2) > block/catch/with/etc(3+)
      // Always skip global scope
      const scopePriority: Record<string, number> = {
        local: 1,
        closure: 2,
      };
      let scopeCount = 0;

      for (const scope of selectedFrame.scopeChain) {
        if (scope.type === 'global') {
          continue;
        }

        const priority = scopePriority[scope.type] ?? 3;
        if (priority > maxDepth) {
          continue;
        }
        scopeCount++;

        const scopeName = scope.name || scope.type;
        response.appendResponseLine(`\n  [${scopeName}]:`);

        const structuredScope: (typeof structuredScopes)[number] = {
          name: scopeName,
          type: scope.type,
          variables: [],
          omittedCount: 0,
        };

        if (scope.object.objectId) {
          try {
            const variables = await debugger_.getScopeVariables(
              scope.object.objectId,
            );

            if (variables.length === 0) {
              response.appendResponseLine('    (empty)');
            } else {
              for (const variable of variables.slice(0, 20)) {
                const rawValueStr =
                  typeof variable.value === 'string'
                    ? `"${variable.value}"`
                    : (JSON.stringify(variable.value) ?? 'undefined');
                const truncated = rawValueStr.length > 200;
                const valueStr = truncated
                  ? rawValueStr.slice(0, 200) + '...(truncated)'
                  : rawValueStr;
                response.appendResponseLine(
                  `    ${variable.name}: ${valueStr}`,
                );
                structuredScope.variables.push({
                  name: variable.name,
                  type: variable.type,
                  value: valueStr,
                  truncated,
                });
              }
              if (variables.length > 20) {
                structuredScope.omittedCount = variables.length - 20;
                response.appendResponseLine(
                  `    ... and ${structuredScope.omittedCount} more`,
                );
              }
            }
          } catch {
            structuredScope.error = 'unable to retrieve variables';
            response.appendResponseLine('    (unable to retrieve variables)');
          }
        }
        structuredScopes.push(structuredScope);
      }

      if (scopeCount === 0) {
        response.appendResponseLine('    (no matching scopes)');
      }
    }

    response.setStructuredContent({
      paused: true,
      reason: pausedState.reason ?? null,
      hitBreakpoints: pausedState.hitBreakpoints ?? [],
      callFrames: pausedState.callFrames.map((frame, index) => ({
        frameIndex: index,
        callFrameId: frame.callFrameId,
        functionName: frame.functionName,
        url: frame.url,
        location: {
          scriptId: frame.location.scriptId,
          lineNumber: frame.location.lineNumber + 1,
          columnNumber: frame.location.columnNumber,
        },
      })),
      ...(request.params.includeScopes ? {scopes: structuredScopes} : {}),
    });
  },
});

/**
 * Resume execution after a breakpoint.
 */
export const pauseOrResume = defineTool({
  name: 'pause_or_resume',
  description:
    'Explicitly requests an immediate pause or resumes an existing paused execution; it never toggles implicitly. Use a code breakpoint or break_on_xhr instead when a specific statement/request should stop, and use get_paused_info before resuming if evidence must be collected. Resuming invalidates current callFrameIds and frame indices.',
  annotations: {
    title: 'Pause / Resume',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: false,
  },
  capabilities: ['debugger'],
  outputSchema: createToolOutputSchema({
    action: zod.enum(['pause', 'resume']),
    state: zod.enum(['running', 'pause_requested']),
  }),
  schema: {
    action: zod
      .enum(['pause', 'resume'])
      .describe(
        'Use "pause" only while running, or "resume" only after a breakpoint/manual pause. Resume after get_paused_info/evaluate_script/step inspection is complete.',
      ),
  },
  handler: async (request, response, context) => {
    const debugger_ = context.debuggerContext;

    requireDebuggerEnabled(debugger_);

    try {
      if (request.params.action === 'resume') {
        if (!debugger_.isPaused()) {
          throw new ToolError(
            'CONFLICT',
            'Execution is already running; action=resume is not applicable.',
          );
        }
        await debugger_.resume();
        response.appendResponseLine('Execution resumed.');
        response.setStructuredContent({action: 'resume', state: 'running'});
      } else {
        if (debugger_.isPaused()) {
          throw new ToolError(
            'CONFLICT',
            'Execution is already paused; action=pause is not applicable.',
          );
        }
        await debugger_.pause();
        response.appendResponseLine(
          'Pause requested. Waiting for execution to pause...',
        );
        response.setStructuredContent({
          action: 'pause',
          state: 'pause_requested',
        });
      }
    } catch (error) {
      throwToolFailure('CDP_ERROR', 'Execution action failed', error);
    }
  },
});

/**
 * Step execution: over, into, or out.
 */
export const step = defineTool({
  name: 'step',
  description:
    'Advances JavaScript execution by one debugger operation from an existing pause and returns the next stopped call frame with concise source context. Use after get_paused_info or evaluate_script when control flow still needs tracing; it cannot start from running execution. Each advance invalidates prior callFrameIds, so inspect the new pause again as needed, then use pause_or_resume(action="resume") to finish.',
  annotations: {
    title: 'Step',
    category: ToolCategory.REVERSE_ENGINEERING,
    readOnlyHint: false,
  },
  capabilities: ['debugger'],
  outputSchema: createToolOutputSchema({
    direction: zod.enum(['over', 'into', 'out']),
    callFrame: zod.object({
      callFrameId: zod.string(),
      functionName: zod.string(),
      url: zod.string(),
      location: zod.object({
        scriptId: zod.string(),
        lineNumber: zod.number().int(),
        columnNumber: zod.number().int(),
      }),
    }),
    totalFrames: zod.number().int(),
    args: zod.string().optional(),
    snippet: zod.string().optional(),
  }),
  schema: {
    direction: zod
      .enum(['over', 'into', 'out'])
      .describe(
        'Choose "over" for the next statement without entering calls, "into" to follow a call, or "out" to continue until the current function returns.',
      ),
  },
  handler: async (request, response, context) => {
    const debugger_ = context.debuggerContext;

    requireDebuggerEnabled(debugger_);

    if (!debugger_.isPaused()) {
      throw new ToolError(
        'PRECONDITION_FAILED',
        'Execution is not paused. Cannot step.',
      );
    }

    const {direction} = request.params;
    const labels = {
      over: 'Stepped over',
      into: 'Stepped into',
      out: 'Stepped out',
    } as const;

    try {
      const frame =
        direction === 'over'
          ? await debugger_.stepOver()
          : direction === 'into'
            ? await debugger_.stepInto()
            : await debugger_.stepOut();
      const summary = await appendStepSummary(
        response,
        debugger_,
        labels[direction],
        frame,
      );
      response.setStructuredContent({
        direction,
        callFrame: {
          callFrameId: frame.callFrameId,
          functionName: frame.functionName,
          url: frame.url,
          location: {
            scriptId: frame.location.scriptId,
            lineNumber: frame.location.lineNumber + 1,
            columnNumber: frame.location.columnNumber,
          },
        },
        totalFrames: debugger_.getPausedState().callFrames.length,
        ...(summary.args !== undefined ? {args: summary.args} : {}),
        ...(summary.snippet !== undefined ? {snippet: summary.snippet} : {}),
      });
    } catch (error) {
      throwToolFailure('CDP_ERROR', `Failed to step ${direction}`, error);
    }
  },
});
