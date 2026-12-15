/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

export {
  breakOnDom,
  breakOnEvent,
  breakOnXhr,
  listBreakpoints,
  removeBreakpoint,
  setBreakpoint,
  setPauseOnExceptions,
} from './breakpoints.js';
export {
  getPausedInfo,
  getRequestInitiator,
  pauseOrResume,
  step,
} from './execution.js';
export {
  getScriptSource,
  listScripts,
  saveScriptSource,
  searchInSources,
} from './sources.js';
