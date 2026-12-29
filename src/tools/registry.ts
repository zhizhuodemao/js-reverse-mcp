/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  breakOnDom,
  breakOnEvent,
  breakOnXhr,
  listBreakpoints,
  removeBreakpoint,
  setBreakpoint,
  setPauseOnExceptions,
} from './breakpoints.js';
import {emulateDevice} from './emulation.js';
import {
  getPausedInfo,
  getRequestInitiator,
  pauseOrResume,
  step,
} from './execution.js';
import {listFrames, selectFrame} from './frames.js';
import {
  addInitScript,
  listInitScripts,
  removeInitScript,
} from './initScripts.js';
import {clickElement, fillElement, pressKey} from './interaction.js';
import {
  clearNetworkRequests,
  getNetworkRequest,
  listNetworkRequests,
  saveNetworkRequest,
  setBlockedUrls,
} from './network.js';
import {
  closeBrowser,
  closePage,
  listPages,
  navigatePage,
  newPage,
  selectPage,
} from './pages.js';
import {screenshot} from './screenshot.js';
import {evaluateScript} from './script.js';
import {clearSiteData, listCookies} from './siteData.js';
import {
  getScriptSource,
  listScripts,
  saveScriptSource,
  searchInSources,
} from './sources.js';
import type {ToolDefinition} from './ToolDefinition.js';
import {getWebSocketMessages, listWebSocketConnections} from './websocket.js';

export function createToolRegistry(
  tools: readonly ToolDefinition[],
): readonly ToolDefinition[] {
  const seen = new Set<string>();
  for (const tool of tools) {
    if (seen.has(tool.name)) {
      throw new Error(`Duplicate MCP tool name registered: "${tool.name}"`);
    }
    seen.add(tool.name);
  }
  return [...tools].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Explicit manifest of all MCP tools exposed by js-reverse-mcp.
 * Kept explicit instead of scanning module exports via Object.values so helper
 * exports can never be registered accidentally.
 */
export const ALL_TOOLS: readonly ToolDefinition[] = createToolRegistry([
  // Navigation, pages, frames, and interaction
  listPages,
  selectPage,
  newPage,
  navigatePage,
  closePage,
  closeBrowser,
  listFrames,
  selectFrame,
  clickElement,
  fillElement,
  pressKey,
  screenshot,
  // Browser state
  listCookies,
  clearSiteData,
  emulateDevice,
  // Network and WebSocket
  listNetworkRequests,
  getNetworkRequest,
  saveNetworkRequest,
  clearNetworkRequests,
  setBlockedUrls,
  listWebSocketConnections,
  getWebSocketMessages,
  // Sources
  listScripts,
  getScriptSource,
  saveScriptSource,
  searchInSources,
  // Breakpoints and pre-load scripts
  setBreakpoint,
  breakOnXhr,
  breakOnEvent,
  breakOnDom,
  setPauseOnExceptions,
  removeBreakpoint,
  listBreakpoints,
  addInitScript,
  listInitScripts,
  removeInitScript,
  // Execution and runtime evaluation
  getRequestInitiator,
  getPausedInfo,
  pauseOrResume,
  step,
  evaluateScript,
] as unknown as ToolDefinition[]);
