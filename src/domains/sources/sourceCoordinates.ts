/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import {ToolError} from '../../ToolError.js';

/**
 * Document-global start position of a script from CDP Debugger.scriptParsed.
 * External .js files have (0, 0); inline <script> blocks in HTML have the
 * 0-based line and column where the script content starts in the document.
 */
export interface ScriptOrigin {
  startLine?: number;
  startColumn?: number;
}

export interface ZeroBasedLocation {
  lineNumber: number;
  columnNumber: number;
}

export interface ScriptLineIndex {
  raw: string;
  lineStarts: number[];
}

/**
 * Converts a 0-based script-local coordinate (as returned by
 * Debugger.getScriptSource / Debugger.searchInContent) into a 0-based CDP
 * document-global coordinate (as required by Debugger.setBreakpoint,
 * Debugger.setBreakpointByUrl, and reported by CallFrame.location).
 */
export function scriptToDocumentLocation(
  origin: ScriptOrigin | undefined,
  local: ZeroBasedLocation,
): ZeroBasedLocation {
  const startLine = origin?.startLine ?? 0;
  const startColumn = origin?.startColumn ?? 0;
  return {
    lineNumber: startLine + local.lineNumber,
    columnNumber:
      local.lineNumber === 0
        ? startColumn + local.columnNumber
        : local.columnNumber,
  };
}

/**
 * Converts a 0-based CDP document-global coordinate into a 0-based
 * script-local coordinate suitable for indexing into getScriptSource() text.
 */
export function documentToScriptLocation(
  origin: ScriptOrigin | undefined,
  doc: ZeroBasedLocation,
): ZeroBasedLocation {
  const startLine = origin?.startLine ?? 0;
  const startColumn = origin?.startColumn ?? 0;
  const localLine = doc.lineNumber - startLine;
  return {
    lineNumber: localLine,
    columnNumber:
      localLine === 0
        ? Math.max(0, doc.columnNumber - startColumn)
        : doc.columnNumber,
  };
}

export function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Computes 0-based UTF-16 character start offsets for every line in raw script
 * source, splitting on LF (\n) to match V8's Debugger.searchInContent line
 * numbering (which splits on \n / \r\n and keeps lone \r within a line).
 */
export function buildScriptLineIndex(raw: string): ScriptLineIndex {
  const lineStarts: number[] = [0];
  for (let i = 0; i < raw.length; i++) {
    if (raw.charCodeAt(i) === 10) {
      lineStarts.push(i + 1);
    }
  }
  return {raw, lineStarts};
}

/**
 * Returns the raw (un-trimmed) text of a 0-based script-local line, stripping
 * only the terminating LF (\n) or CRLF (\r\n) line break.
 */
export function getRawLineAt(
  index: ScriptLineIndex,
  lineNumber: number,
): string | undefined {
  const start = index.lineStarts[lineNumber];
  if (start === undefined) {
    return undefined;
  }
  let end =
    lineNumber + 1 < index.lineStarts.length
      ? index.lineStarts[lineNumber + 1]
      : index.raw.length;
  if (end > start && index.raw.charCodeAt(end - 1) === 10) {
    end--;
    if (end > start && index.raw.charCodeAt(end - 1) === 13) {
      end--;
    }
  }
  return index.raw.substring(start, end);
}

export function findFirstMatchInLine(
  line: string,
  matcher: RegExp,
): {index: number; length: number} | undefined {
  const result = matcher.exec(line);
  if (!result) {
    return undefined;
  }
  return {index: result.index, length: result[0].length};
}

export function findAllLiteralOccurrencesInLine(
  line: string,
  needle: string,
): number[] {
  const columns: number[] = [];
  if (!needle) {
    return columns;
  }
  let pos = 0;
  while (pos <= line.length) {
    const col = line.indexOf(needle, pos);
    if (col === -1) {
      break;
    }
    columns.push(col);
    pos = col + Math.max(1, needle.length);
  }
  return columns;
}

/**
 * Fails loudly when every candidate script failed to search so callers never
 * misreport a total CDP search failure as "not found" or "zero matches".
 */
export function assertSearchCoverage(
  searchedScripts: number,
  failedScripts: number,
): void {
  if (searchedScripts === 0 && failedScripts > 0) {
    throw new ToolError(
      'CDP_ERROR',
      `Source search failed across all ${failedScripts} candidate script(s).`,
      {retryable: true},
    );
  }
}
