/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {ElementHandle, Frame} from '../third_party/index.js';
import {zod} from '../third_party/index.js';
import {ToolError} from '../ToolError.js';
import {
  type PauseStateReader,
  waitForActionOrPause,
} from '../utils/pauseAware.js';

import {ToolCategory} from './categories.js';
import {
  createToolOutputSchema,
  defineTool,
  timeoutSchema,
} from './ToolDefinition.js';

const MODIFIERS = ['Alt', 'Control', 'ControlOrMeta', 'Meta', 'Shift'] as const;

type ClickModifier = (typeof MODIFIERS)[number];

function resolveModifierKey(modifier: ClickModifier): string {
  if (modifier === 'ControlOrMeta') {
    return process.platform === 'darwin' ? 'Meta' : 'Control';
  }
  return modifier;
}

const ELEMENT_METADATA_SCHEMA = zod.object({
  tagName: zod.string(),
  id: zod.string().nullable(),
  role: zod.string().nullable(),
  text: zod.string(),
  ariaLabel: zod.string().nullable(),
});

interface ElementMetadata {
  tagName: string;
  id: string | null;
  role: string | null;
  text: string;
  ariaLabel: string | null;
}

function throwIfAbortedBeforeAction(
  signal: AbortSignal | undefined,
  actionLabel: string,
): void {
  if (!signal?.aborted) {
    return;
  }
  const reason = signal.reason;
  const message =
    reason instanceof Error
      ? reason.message
      : reason === undefined
        ? 'Operation was cancelled'
        : String(reason);
  const code = /timed?\s*out|timeout/i.test(message) ? 'TIMEOUT' : 'CANCELLED';
  throw new ToolError(
    code,
    `${message} (aborted before dispatching ${actionLabel}; no action was performed).`,
    {cause: reason, retryable: true},
  );
}

async function verifyFocus(
  element: ElementHandle<Node>,
  index: number,
  mode: 'press' | 'fill' | 'append',
): Promise<void> {
  const focused = await element.evaluate((node, action) => {
    // A contenteditable descendant shares its editing host's focus. Keep the
    // original handle for selection and input, including for shadow trees.
    if (action !== 'press' && node instanceof HTMLElement) {
      let host = node;
      while (host.isContentEditable && host.parentElement?.isContentEditable) {
        host = host.parentElement;
      }
      if (action === 'fill') host.focus();
      node = host;
    }
    const root = node.getRootNode();
    return (
      (root instanceof Document || root instanceof ShadowRoot) &&
      root.activeElement === node
    );
  }, mode);
  if (focused) return;
  if (mode === 'press') {
    throw new ToolError(
      'PRECONDITION_FAILED',
      `Matched element at index ${index} cannot receive keyboard focus.`,
    );
  }
  throw new ToolError(
    'CONFLICT',
    `Matched element at index ${index} did not retain focus.` +
      (mode === 'append'
        ? ' Typing stopped. The field may contain a partial value.'
        : ''),
    {retryable: false},
  );
}

async function withVerifiedVisibleElement(
  frame: Frame,
  selector: string,
  explicitIndex: number | undefined,
  actionLabel: string,
  signal: AbortSignal | undefined,
  act: (element: ElementHandle<Node>) => Promise<void>,
  debugger_?: PauseStateReader,
): Promise<{
  index: number;
  matchedCount: number;
  metadata: ElementMetadata;
  paused: boolean;
}> {
  throwIfAbortedBeforeAction(signal, actionLabel);
  const matches = frame.locator(`css=${selector}`);
  // Resolve one snapshot of handles. Counting and then acting through a
  // Locator would resolve the selector twice and could silently choose a
  // replacement node after a DOM update.
  const elements = await matches.elementHandles();
  const count = elements.length;
  const index = explicitIndex ?? 0;
  let dispatched = false;

  try {
    throwIfAbortedBeforeAction(signal, actionLabel);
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
    if (index >= count) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        `index ${index} is out of range for ${count} matched elements.`,
      );
    }

    const element = elements[index]!;
    if (!(await element.isVisible())) {
      throw new ToolError(
        'PRECONDITION_FAILED',
        `Matched element at index ${index} is not visible.`,
      );
    }
    throwIfAbortedBeforeAction(signal, actionLabel);

    const metadata = await element.evaluate(node => {
      const domElement = node as Element;
      return {
        tagName: domElement.tagName.toLowerCase(),
        id: domElement.id || null,
        role: domElement.getAttribute('role'),
        text: (domElement.textContent ?? '').trim().slice(0, 200),
        ariaLabel: domElement.getAttribute('aria-label'),
      };
    });

    // Final cancellation gate immediately before dispatching the irreversible
    // side effect: never click/fill/press after timeout or cancellation.
    throwIfAbortedBeforeAction(signal, actionLabel);
    dispatched = true;

    // Keep the exact verified node pinned; an ElementHandle fails if the node
    // detaches instead of silently resolving a replacement element.
    const outcome = await waitForActionOrPause(act(element), debugger_);
    if (outcome.status === 'paused') {
      return {index, matchedCount: count, metadata, paused: true};
    }
    if (outcome.status === 'error') {
      throw outcome.error;
    }
    return {index, matchedCount: count, metadata, paused: false};
  } catch (error) {
    if (error instanceof ToolError) {
      throw error;
    }
    if (error instanceof Error && /timed?\s*out|timeout/i.test(error.message)) {
      throw error;
    }
    if (signal?.aborted) {
      throw error;
    }
    throw new ToolError(
      'CONFLICT',
      dispatched
        ? `The verified element changed, detached, or could not complete the ${actionLabel}. Side effects may have already occurred; inspect current state before retrying.`
        : `The verified element changed or detached before dispatching the ${actionLabel}.`,
      {cause: error, retryable: !dispatched},
    );
  } finally {
    if (debugger_?.isEnabled() && debugger_.isPaused()) {
      void Promise.allSettled(
        elements.map(element => element.dispose().catch(() => undefined)),
      );
    } else {
      await Promise.allSettled(elements.map(element => element.dispose()));
    }
  }
}

/**
 * A deliberately small interaction primitive: one verified element or one
 * top-level viewport coordinate, one real CDP click.
 */
export const clickElement = defineTool({
  name: 'click_element',
  description:
    'Dispatches one real CDP mouse click (isTrusted=true). Pass selector to click a single visible element in the selected frame (pierces open and closed shadow roots when selector starts inside the shadow tree; fails with CONFLICT on multiple matches without index or PRECONDITION_FAILED if not visible), OR pass both x and y (mutually exclusive with selector and index) to click top-level CSS viewport coordinates on the selected page (useful for canvas/WebGL or selector-less shadow hit layers; coordinates are always top-page CSS pixels even when an iframe is selected).',
  annotations: {
    title: 'Click Element',
    category: ToolCategory.NAVIGATION,
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: true,
  },
  outputSchema: createToolOutputSchema({
    action: zod.literal('click'),
    selector: zod.string().optional(),
    index: zod.number().int().optional(),
    matchedCount: zod.number().int().optional(),
    element: ELEMENT_METADATA_SCHEMA.optional(),
    x: zod.number().optional(),
    y: zod.number().optional(),
    paused: zod.boolean().optional(),
  }),
  schema: {
    selector: zod
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        'CSS selector evaluated in the selected frame (pierces open/closed shadow roots when starting inside the shadow tree, without host ancestors). Mutually exclusive with x and y.',
      ),
    index: zod
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'Zero-based match index. Required when selector matches more than one element; invalid without selector.',
      ),
    x: zod
      .number()
      .finite()
      .optional()
      .describe(
        'Top-level page CSS viewport X coordinate in pixels (must be paired with y; mutually exclusive with selector and index). Always relative to the selected page viewport, even if an iframe is selected.',
      ),
    y: zod
      .number()
      .finite()
      .optional()
      .describe(
        'Top-level page CSS viewport Y coordinate in pixels (must be paired with x; mutually exclusive with selector and index). Always relative to the selected page viewport, even if an iframe is selected.',
      ),
    button: zod
      .enum(['left', 'middle', 'right'])
      .default('left')
      .describe('Mouse button (default: "left").'),
    modifiers: zod
      .array(zod.enum(MODIFIERS))
      .optional()
      .describe('Optional keyboard modifiers held during the click.'),
    ...timeoutSchema,
  },
  handler: async (request, response, context) => {
    const {
      selector,
      index: explicitIndex,
      x,
      y,
      button,
      modifiers,
      timeout,
    } = request.params;
    const hasSelector = selector !== undefined;
    const hasX = x !== undefined;
    const hasY = y !== undefined;
    const hasCoords = hasX || hasY;

    if (hasSelector && hasCoords) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'selector and (x, y) coordinates are mutually exclusive.',
      );
    }
    if (!hasSelector && !hasCoords) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'Provide either selector or both x and y viewport coordinates.',
      );
    }
    if (hasCoords && (!hasX || !hasY)) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'Both x and y must be provided together for coordinate clicks.',
      );
    }
    if (explicitIndex !== undefined && !hasSelector) {
      throw new ToolError('INVALID_ARGUMENT', 'index requires selector.');
    }

    if (hasSelector) {
      const frame = context.getSelectedFrame();
      const {index, matchedCount, metadata, paused} =
        await withVerifiedVisibleElement(
          frame,
          selector,
          explicitIndex,
          'click',
          request.signal,
          async element => {
            await element.click({
              button,
              modifiers,
              timeout,
            });
          },
          context.debuggerContext,
        );

      response.appendResponseLine(
        paused
          ? `Click on ${metadata.tagName} matched by ${selector} at index ${index} paused execution at a breakpoint.`
          : `Clicked ${metadata.tagName} matched by ${selector} at index ${index}.`,
      );
      response.setStructuredContent({
        action: 'click',
        selector,
        index,
        matchedCount,
        element: metadata,
        ...(paused ? {paused: true} : {}),
      });
      return;
    }

    // Coordinate mode: top-level selected page CSS viewport coordinates.
    throwIfAbortedBeforeAction(request.signal, 'click');
    const page = context.getSelectedPage();
    let viewport: {width: number; height: number} | null = null;
    if (typeof page.evaluate === 'function') {
      viewport = await page
        .evaluate(() => ({
          width: window.innerWidth,
          height: window.innerHeight,
        }))
        .catch(() => null);
    }
    if (!viewport && typeof page.viewportSize === 'function') {
      viewport = page.viewportSize();
    }
    if (
      viewport &&
      (x! < 0 || y! < 0 || x! >= viewport.width || y! >= viewport.height)
    ) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        `Coordinates (${x}, ${y}) are outside the selected page CSS viewport (${viewport.width}x${viewport.height}). Use take_screenshot viewport metadata to convert physical pixels to CSS pixels.`,
      );
    }
    if (x! < 0 || y! < 0) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        `Coordinates (${x}, ${y}) must be non-negative CSS viewport pixels.`,
      );
    }

    throwIfAbortedBeforeAction(request.signal, 'click');
    const heldModifiers: string[] = [];
    let dispatched = false;
    let paused = false;
    try {
      if (modifiers && modifiers.length > 0) {
        for (const mod of modifiers) {
          const key = resolveModifierKey(mod);
          await page.keyboard.down(key);
          heldModifiers.push(key);
        }
      }
      throwIfAbortedBeforeAction(request.signal, 'click');
      dispatched = true;
      const outcome = await waitForActionOrPause(
        page.mouse.click(x!, y!, {button}),
        context.debuggerContext,
      );
      if (outcome.status === 'paused') {
        paused = true;
      } else if (outcome.status === 'error') {
        throw outcome.error;
      }
    } catch (error) {
      if (error instanceof ToolError) {
        throw error;
      }
      if (
        error instanceof Error &&
        /timed?\s*out|timeout/i.test(error.message)
      ) {
        throw error;
      }
      if (request.signal?.aborted) {
        throw error;
      }
      throw new ToolError(
        'CONFLICT',
        dispatched
          ? 'Coordinate click may have partially dispatched before failing; inspect page state before retrying.'
          : 'Failed to prepare coordinate click.',
        {cause: error, retryable: !dispatched},
      );
    } finally {
      for (let i = heldModifiers.length - 1; i >= 0; i--) {
        if (paused) {
          void page.keyboard.up(heldModifiers[i]).catch(() => undefined);
        } else {
          await page.keyboard.up(heldModifiers[i]).catch(() => undefined);
        }
      }
    }

    response.appendResponseLine(
      paused
        ? `Click at top-level page CSS viewport coordinates (${x}, ${y}) paused execution at a breakpoint.`
        : `Clicked top-level page CSS viewport coordinates (${x}, ${y}) with ${button} button.`,
    );
    response.setStructuredContent({
      action: 'click',
      x: x!,
      y: y!,
      ...(paused ? {paused: true} : {}),
    });
  },
});

/**
 * Real CDP text input on one verified, visible editable element.
 */
export const fillElement = defineTool({
  name: 'fill_element',
  description:
    'Focuses one visible editable element in the selected frame and inputs text via real CDP events (isTrusted=true). Replaces existing value by default (clear=true); clear=false appends keystrokes without clearing and requires a non-empty value. A focus change or value mismatch can return CONFLICT after partial input. Fails with CONFLICT on multiple matches unless index is set, or PRECONDITION_FAILED if not visible or not editable.',
  annotations: {
    title: 'Fill Element',
    category: ToolCategory.NAVIGATION,
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: true,
  },
  outputSchema: createToolOutputSchema({
    action: zod.literal('fill'),
    selector: zod.string(),
    index: zod.number().int(),
    matchedCount: zod.number().int(),
    charLength: zod.number().int(),
    cleared: zod.boolean(),
    element: ELEMENT_METADATA_SCHEMA,
    paused: zod.boolean().optional(),
  }),
  schema: {
    selector: zod
      .string()
      .trim()
      .min(1)
      .describe(
        'CSS selector evaluated in the selected frame (pierces open/closed shadow roots when starting inside the shadow tree, without host ancestors).',
      ),
    value: zod
      .string()
      .describe(
        'Text to input. Empty string is valid only when clear=true (clears the field).',
      ),
    index: zod
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'Zero-based match index. Required when selector matches more than one element.',
      ),
    clear: zod
      .boolean()
      .optional()
      .default(true)
      .describe(
        'Replace existing value when true (default); append keystrokes when false.',
      ),
    ...timeoutSchema,
  },
  handler: async (request, response, context) => {
    const {
      selector,
      value,
      index: explicitIndex,
      clear,
      timeout,
    } = request.params;
    if (!clear && value.length === 0) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'value must be non-empty when clear=false.',
      );
    }

    const frame = context.getSelectedFrame();
    const {index, matchedCount, metadata, paused} =
      await withVerifiedVisibleElement(
        frame,
        selector,
        explicitIndex,
        'fill',
        request.signal,
        async element => {
          if (!(await element.isEditable())) {
            throw new ToolError(
              'PRECONDITION_FAILED',
              `Matched element at index ${explicitIndex ?? 0} is not editable.`,
            );
          }
          const readValue = () =>
            element.evaluate(node => {
              if (
                node instanceof HTMLInputElement ||
                node instanceof HTMLTextAreaElement
              )
                return node.value;
              if (node instanceof HTMLElement && node.isContentEditable)
                return node.innerText;
              return null;
            });
          const before = clear ? '' : await readValue();
          throwIfAbortedBeforeAction(request.signal, 'fill');
          await verifyFocus(element, explicitIndex ?? 0, 'fill');
          throwIfAbortedBeforeAction(request.signal, 'fill');
          if (clear) {
            await element.fill(value, {timeout});
          } else {
            // Collapse any existing text selection to the end so append mode
            // inserts after existing content rather than overwriting selected text.
            const collapsed = await element.evaluate(node => {
              if (
                node instanceof HTMLInputElement ||
                node instanceof HTMLTextAreaElement
              ) {
                const len = node.value.length;
                try {
                  node.setSelectionRange(len, len);
                  return true;
                } catch {
                  // Input types such as number/email reject setSelectionRange;
                  // reassigning value clears the active selection and places the
                  // caret at the end without firing extra user input events.
                  const current = node.value;
                  node.value = '';
                  node.value = current;
                  return true;
                }
              } else if (
                node instanceof HTMLElement &&
                node.isContentEditable
              ) {
                const selection = window.getSelection();
                if (selection) {
                  const range = document.createRange();
                  range.selectNodeContents(node);
                  range.collapse(false);
                  selection.removeAllRanges();
                  selection.addRange(range);
                }
                return true;
              }
              return false;
            });
            if (!collapsed) {
              await element.press('ArrowRight', {timeout});
            }
            const keyboard = context.getSelectedPage().keyboard;
            const start = Date.now();
            for (const char of value) {
              await verifyFocus(element, explicitIndex ?? 0, 'append');
              request.signal?.throwIfAborted();
              if (timeout && Date.now() - start >= timeout) {
                throw new ToolError(
                  'TIMEOUT',
                  'Typing timed out. The field may contain a partial value.',
                  {retryable: false},
                );
              }
              await keyboard.type(char);
            }
          }
          if (
            context.debuggerContext?.isEnabled() &&
            context.debuggerContext.isPaused()
          ) {
            return;
          }
          const expected = (before ?? '') + value;
          const after = await readValue();
          if (after !== null && after !== expected.replace(/\r\n?/g, '\n')) {
            throw new ToolError(
              'CONFLICT',
              'The field did not retain the requested value. Inspect the page before retrying.',
              {retryable: false},
            );
          }
        },
        context.debuggerContext,
      );

    response.appendResponseLine(
      paused
        ? `Input on ${metadata.tagName} matched by ${selector} at index ${index} paused execution at a breakpoint.`
        : `${clear ? 'Filled' : 'Typed into'} ${metadata.tagName} matched by ${selector} at index ${index} (${value.length} chars).`,
    );
    response.setStructuredContent({
      action: 'fill',
      selector,
      index,
      matchedCount,
      charLength: value.length,
      cleared: clear,
      element: metadata,
      ...(paused ? {paused: true} : {}),
    });
  },
});

/**
 * Real CDP key press on a verified visible element or the currently focused element.
 */
export const pressKey = defineTool({
  name: 'press_key',
  description:
    'Dispatches one real CDP keyboard press (isTrusted=true), such as Enter, Escape, Tab, or Control+A. When selector is provided, verifies and focuses that single visible element in the selected frame first; when omitted, dispatches to the currently focused element on the selected page. index is invalid without selector.',
  annotations: {
    title: 'Press Key',
    category: ToolCategory.NAVIGATION,
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: true,
  },
  outputSchema: createToolOutputSchema({
    action: zod.literal('press_key'),
    key: zod.string(),
    selector: zod.string().optional(),
    index: zod.number().int().optional(),
    matchedCount: zod.number().int().optional(),
    element: ELEMENT_METADATA_SCHEMA.optional(),
    paused: zod.boolean().optional(),
  }),
  schema: {
    key: zod
      .string()
      .trim()
      .min(1)
      .describe(
        'Key or shortcut chord (e.g. "Enter", "Escape", "Tab", "Backspace", "ArrowDown", "Control+A").',
      ),
    selector: zod
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        'Optional CSS selector in the selected frame to verify and focus before pressing key (pierces open/closed shadow roots when starting inside the shadow tree, without host ancestors).',
      ),
    index: zod
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'Zero-based match index for selector. Invalid unless selector is provided.',
      ),
    ...timeoutSchema,
  },
  handler: async (request, response, context) => {
    const {key, selector, index: explicitIndex, timeout} = request.params;
    if (explicitIndex !== undefined && selector === undefined) {
      throw new ToolError('INVALID_ARGUMENT', 'index requires selector.');
    }

    if (selector !== undefined) {
      const frame = context.getSelectedFrame();
      const {index, matchedCount, metadata, paused} =
        await withVerifiedVisibleElement(
          frame,
          selector,
          explicitIndex,
          'key press',
          request.signal,
          async element => {
            const isDisabled = await element.isDisabled().catch(() => false);
            if (isDisabled) {
              throw new ToolError(
                'PRECONDITION_FAILED',
                `Matched element at index ${explicitIndex ?? 0} is disabled and cannot receive keyboard focus.`,
              );
            }
            await element.focus();
            await verifyFocus(element, explicitIndex ?? 0, 'press');
            throwIfAbortedBeforeAction(request.signal, 'key press');
            await element.press(key, {timeout});
          },
          context.debuggerContext,
        );
      response.appendResponseLine(
        paused
          ? `Key press "${key}" on ${metadata.tagName} matched by ${selector} at index ${index} paused execution at a breakpoint.`
          : `Pressed "${key}" on ${metadata.tagName} matched by ${selector} at index ${index}.`,
      );
      response.setStructuredContent({
        action: 'press_key',
        key,
        selector,
        index,
        matchedCount,
        element: metadata,
        ...(paused ? {paused: true} : {}),
      });
      return;
    }

    throwIfAbortedBeforeAction(request.signal, 'key press');
    const page = context.getSelectedPage();
    const outcome = await waitForActionOrPause(
      page.keyboard.press(key),
      context.debuggerContext,
    );
    if (outcome.status === 'error') {
      throw outcome.error;
    }
    const paused = outcome.status === 'paused';
    response.appendResponseLine(
      paused
        ? `Key press "${key}" on the active element paused execution at a breakpoint.`
        : `Pressed "${key}" on the active element.`,
    );
    response.setStructuredContent({
      action: 'press_key',
      key,
      ...(paused ? {paused: true} : {}),
    });
  },
});
