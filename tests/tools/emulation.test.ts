/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {zod} from '../../src/third_party/index.js';
import {ToolError} from '../../src/ToolError.js';
import {emulateDevice} from '../../src/tools/emulation.js';
import type {DeviceEmulationOptions} from '../../src/tools/ToolDefinition.js';

const noopRes = {
  appendResponseLine: () => undefined,
  setStructuredContent: () => undefined,
} as never;

test('emulate_device enforces strict parameter constraints and merges preset overrides', async () => {
  const schema = zod.object(emulateDevice.schema);

  for (const invalid of [
    {},
    {reset: true, preset: 'iphone'},
    {reset: true, width: 390, height: 844},
    {width: 390},
    {height: 844},
    {mobile: true},
    {deviceScaleFactor: 3},
  ]) {
    await assert.rejects(
      emulateDevice.handler(
        {params: schema.parse(invalid)},
        noopRes,
        {} as never,
      ),
      (error: unknown) =>
        error instanceof ToolError && error.code === 'INVALID_ARGUMENT',
    );
  }

  let captured: DeviceEmulationOptions | undefined;
  let resetCalls = 0;
  const ctx = {
    emulateDevice: async (options: DeviceEmulationOptions) => {
      captured = options;
      return {active: true, ...options};
    },
    resetDeviceEmulation: async () => {
      resetCalls++;
    },
  } as never;

  await emulateDevice.handler(
    {params: schema.parse({preset: 'iphone', width: 430, height: 932})},
    noopRes,
    ctx,
  );
  assert.equal(captured?.width, 430);
  assert.equal(captured?.height, 932);
  assert.equal(captured?.deviceScaleFactor, 3);
  assert.equal(captured?.mobile, true);
  assert.equal(captured?.hasTouch, true);
  assert.match(captured?.userAgent ?? '', /iPhone/);

  await emulateDevice.handler(
    {params: schema.parse({reset: true})},
    noopRes,
    ctx,
  );
  assert.equal(resetCalls, 1);
});
