/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import {zod} from '../third_party/index.js';
import {ToolError} from '../ToolError.js';

import {ToolCategory} from './categories.js';
import {
  createToolOutputSchema,
  defineTool,
  type DeviceEmulationOptions,
} from './ToolDefinition.js';

const DEVICE_PRESETS = ['iphone', 'android', 'tablet'] as const;
type DevicePreset = (typeof DEVICE_PRESETS)[number];

const PRESET_PROFILES: Record<
  DevicePreset,
  Required<
    Pick<
      DeviceEmulationOptions,
      | 'width'
      | 'height'
      | 'deviceScaleFactor'
      | 'mobile'
      | 'hasTouch'
      | 'userAgent'
      | 'platform'
    >
  >
> = {
  iphone: {
    width: 390,
    height: 844,
    deviceScaleFactor: 3,
    mobile: true,
    hasTouch: true,
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    platform: 'iPhone',
  },
  android: {
    width: 412,
    height: 915,
    deviceScaleFactor: 2.625,
    mobile: true,
    hasTouch: true,
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    platform: 'Linux armv81',
  },
  tablet: {
    width: 820,
    height: 1180,
    deviceScaleFactor: 2,
    mobile: true,
    hasTouch: true,
    userAgent:
      'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    platform: 'iPad',
  },
};

export const emulateDevice = defineTool({
  name: 'emulate_device',
  description:
    'Applies browser-level CDP device/mobile emulation (viewport metrics, DPR, touch, HTTP User-Agent, optional locale/timezone) to the selected page without JS injection or Debugger activation, or clears all overrides with reset=true. reset=true is mutually exclusive with all override parameters. Takes effect for subsequent requests/reloads.',
  annotations: {
    title: 'Emulate Device',
    category: ToolCategory.BROWSER_STATE,
    readOnlyHint: false,
    idempotentHint: true,
  },
  outputSchema: createToolOutputSchema({
    active: zod.boolean(),
    preset: zod.enum(DEVICE_PRESETS).nullable().optional(),
    width: zod.number().int().nullable().optional(),
    height: zod.number().int().nullable().optional(),
    deviceScaleFactor: zod.number().nullable().optional(),
    mobile: zod.boolean().nullable().optional(),
    hasTouch: zod.boolean().nullable().optional(),
    userAgent: zod.string().nullable().optional(),
    locale: zod.string().nullable().optional(),
    timezoneId: zod.string().nullable().optional(),
  }),
  schema: {
    reset: zod
      .boolean()
      .optional()
      .describe(
        'Set true to clear all device, touch, UA, locale, and timezone overrides on the selected page. Mutually exclusive with all other parameters.',
      ),
    preset: zod
      .enum(DEVICE_PRESETS)
      .optional()
      .describe(
        'Built-in mobile profile ("iphone", "android", or "tablet"). Individual parameters below override fields from the preset.',
      ),
    width: zod
      .number()
      .int()
      .positive()
      .optional()
      .describe('Viewport width in CSS pixels. Must be paired with height.'),
    height: zod
      .number()
      .int()
      .positive()
      .optional()
      .describe('Viewport height in CSS pixels. Must be paired with width.'),
    deviceScaleFactor: zod
      .number()
      .positive()
      .optional()
      .describe(
        'Device pixel ratio (default: 2 when width+height are set without preset). Requires width+height or preset.',
      ),
    mobile: zod
      .boolean()
      .optional()
      .describe(
        'Emulate mobile meta viewport semantics (default: true when width+height are set without preset). Requires width+height or preset.',
      ),
    hasTouch: zod
      .boolean()
      .optional()
      .describe('Enable or disable touch emulation.'),
    userAgent: zod
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        'HTTP User-Agent and navigator.userAgent override applied at the CDP Emulation layer.',
      ),
    locale: zod
      .string()
      .trim()
      .min(1)
      .optional()
      .describe('Optional BCP-47 locale override (e.g. "zh-CN", "en-US").'),
    timezoneId: zod
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        'Optional IANA timezone override (e.g. "Asia/Shanghai", "UTC").',
      ),
  },
  handler: async (request, response, context) => {
    const {
      reset,
      preset,
      width,
      height,
      deviceScaleFactor,
      mobile,
      hasTouch,
      userAgent,
      locale,
      timezoneId,
    } = request.params;

    const hasAnyOverride =
      preset !== undefined ||
      width !== undefined ||
      height !== undefined ||
      deviceScaleFactor !== undefined ||
      mobile !== undefined ||
      hasTouch !== undefined ||
      userAgent !== undefined ||
      locale !== undefined ||
      timezoneId !== undefined;

    if (reset === true) {
      if (hasAnyOverride) {
        throw new ToolError(
          'INVALID_ARGUMENT',
          'reset=true cannot be combined with any device emulation override parameters.',
        );
      }
      await context.resetDeviceEmulation();
      response.appendResponseLine(
        'Cleared device emulation overrides on the selected page.',
      );
      response.setStructuredContent({active: false});
      return;
    }

    if (!hasAnyOverride) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'Provide reset=true or at least one emulation parameter (preset, width+height, hasTouch, userAgent, locale, or timezoneId).',
      );
    }

    if (timezoneId !== undefined) {
      try {
        Intl.DateTimeFormat(undefined, {timeZone: timezoneId});
      } catch {
        throw new ToolError(
          'INVALID_ARGUMENT',
          'Invalid IANA timezoneId: ' + timezoneId,
        );
      }
    }

    if ((width !== undefined) !== (height !== undefined)) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'width and height must be provided together.',
      );
    }

    if (
      (deviceScaleFactor !== undefined || mobile !== undefined) &&
      width === undefined &&
      preset === undefined
    ) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'deviceScaleFactor and mobile require width+height or preset.',
      );
    }

    const base = preset ? PRESET_PROFILES[preset] : undefined;
    const resolvedWidth = width ?? base?.width;
    const resolvedHeight = height ?? base?.height;
    const resolvedMobile =
      mobile ??
      base?.mobile ??
      (resolvedWidth !== undefined ? true : undefined);
    const resolvedHasTouch = hasTouch ?? base?.hasTouch ?? resolvedMobile;

    const state = await context.emulateDevice({
      preset,
      width: resolvedWidth,
      height: resolvedHeight,
      deviceScaleFactor:
        deviceScaleFactor ??
        base?.deviceScaleFactor ??
        (resolvedWidth !== undefined ? 2 : undefined),
      mobile: resolvedMobile,
      hasTouch: resolvedHasTouch,
      userAgent: userAgent ?? base?.userAgent,
      platform: userAgent ? undefined : base?.platform,
      locale,
      timezoneId,
    });

    const parts: string[] = [];
    if (state.preset) parts.push(`preset=${state.preset}`);
    if (state.width !== undefined && state.height !== undefined) {
      parts.push(
        `${state.width}x${state.height}@${state.deviceScaleFactor}x${state.mobile ? ' mobile' : ''}`,
      );
    }
    if (state.hasTouch !== undefined) parts.push(`touch=${state.hasTouch}`);
    if (state.locale) parts.push(`locale=${state.locale}`);
    if (state.timezoneId) parts.push(`tz=${state.timezoneId}`);
    if (state.userAgent) parts.push(`ua=${state.userAgent.slice(0, 60)}`);

    response.appendResponseLine(
      `Device emulation applied (${parts.join(', ')}).`,
    );
    response.setStructuredContent({
      active: state.active,
      preset: state.preset ?? null,
      width: state.width ?? null,
      height: state.height ?? null,
      deviceScaleFactor: state.deviceScaleFactor ?? null,
      mobile: state.mobile ?? null,
      hasTouch: state.hasTouch ?? null,
      userAgent: state.userAgent ?? null,
      locale: state.locale ?? null,
      timezoneId: state.timezoneId ?? null,
    });
  },
});
