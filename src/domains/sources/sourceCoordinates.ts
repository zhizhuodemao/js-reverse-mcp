/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import {ToolError} from '../../ToolError.js';

/**
 * Script origin metadata from CDP Debugger.scriptParsed.
 * - External .js, eval, and new Function scripts have (0, 0).
 * - Plain inline <script> blocks in HTML have (startLine, startColumn) with
 *   hasSourceURL=false, and V8 offsets their breakpoint/callFrame locations by
 *   (startLine, startColumn).
 * - Inline <script> blocks with a //# sourceURL=... directive still report the
 *   HTML tag's (startLine, startColumn), but set hasSourceURL=true and V8
 *   anchors their debugger locations at (0, 0).
 */
export interface ScriptOrigin {
  startLine?: number;
  startColumn?: number;
  hasSourceURL?: boolean;
}

export interface ZeroBasedLocation {
  lineNumber: number;
  columnNumber: number;
}

export interface ScriptLineIndex {
  raw: string;
  lineStarts: number[];
  kind: 'ecmascript' | 'lf';
}

export function getEffectiveScriptOrigin(origin: ScriptOrigin | undefined): {
  startLine: number;
  startColumn: number;
} {
  if (!origin || origin.hasSourceURL) {
    return {startLine: 0, startColumn: 0};
  }
  return {
    startLine: origin.startLine ?? 0,
    startColumn: origin.startColumn ?? 0,
  };
}

/**
 * Converts a 0-based script-local ECMAScript coordinate into a 0-based V8
 * Debugger coordinate (as required by Debugger.setBreakpoint /
 * Debugger.setBreakpointByUrl and reported by CallFrame.location).
 */
export function scriptToDocumentLocation(
  origin: ScriptOrigin | undefined,
  local: ZeroBasedLocation,
): ZeroBasedLocation {
  const {startLine, startColumn} = getEffectiveScriptOrigin(origin);
  return {
    lineNumber: startLine + local.lineNumber,
    columnNumber:
      local.lineNumber === 0
        ? startColumn + local.columnNumber
        : local.columnNumber,
  };
}

/**
 * Converts a 0-based V8 Debugger coordinate into a 0-based script-local
 * ECMAScript coordinate suitable for indexing into getScriptSource() text.
 */
export function documentToScriptLocation(
  origin: ScriptOrigin | undefined,
  doc: ZeroBasedLocation,
): ZeroBasedLocation {
  const {startLine, startColumn} = getEffectiveScriptOrigin(origin);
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
 * Computes 0-based UTF-16 character start offsets for every ECMAScript line in
 * raw script source, splitting on all ECMAScript LineTerminators:
 * CRLF (\r\n as one break), LF (\n), CR (\r), LS (\u2028), and PS (\u2029).
 * Matches V8's JS parser and Debugger breakpoint/callFrame line numbering.
 */
export function buildScriptLineIndex(raw: string): ScriptLineIndex {
  const lineStarts: number[] = [0];
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code === 10 || code === 0x2028 || code === 0x2029) {
      lineStarts.push(i + 1);
    } else if (code === 13) {
      if (raw.charCodeAt(i + 1) === 10) {
        i++;
      }
      lineStarts.push(i + 1);
    }
  }
  return {raw, lineStarts, kind: 'ecmascript'};
}

/**
 * Computes 0-based UTF-16 character start offsets splitting strictly on LF (\n)
 * to match V8 inspector's Debugger.searchInContent line numbering.
 */
export function buildSearchLineIndex(raw: string): ScriptLineIndex {
  const lineStarts: number[] = [0];
  for (let i = 0; i < raw.length; i++) {
    if (raw.charCodeAt(i) === 10) {
      lineStarts.push(i + 1);
    }
  }
  return {raw, lineStarts, kind: 'lf'};
}

/**
 * Returns the raw (un-trimmed) text of a 0-based line in the given index,
 * stripping only the terminating line break recognized by that index kind.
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
  if (end > start) {
    const last = index.raw.charCodeAt(end - 1);
    if (last === 10) {
      end--;
      if (end > start && index.raw.charCodeAt(end - 1) === 13) {
        end--;
      }
    } else if (
      index.kind === 'ecmascript' &&
      (last === 13 || last === 0x2028 || last === 0x2029)
    ) {
      end--;
    }
  }
  return index.raw.substring(start, end);
}

/**
 * Maps a 0-based UTF-16 character offset within index.raw to its 0-based
 * (lineNumber, columnNumber) in that line index.
 */
export function offsetToScriptLocation(
  index: ScriptLineIndex,
  offset: number,
): ZeroBasedLocation {
  const clamped = Math.max(0, Math.min(offset, index.raw.length));
  let lo = 0;
  let hi = index.lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (index.lineStarts[mid] <= clamped) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return {
    lineNumber: lo,
    columnNumber: clamped - index.lineStarts[lo],
  };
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
 * Fails loudly when every candidate script failed to search so read-only
 * search tools never misreport a total CDP search failure as zero matches.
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

/**
 * Fails loudly when any candidate script failed to search during a mutating
 * text-based lookup (such as set_breakpoint(text)), preventing silent
 * misattribution of occurrence=N onto a different script.
 */
export function assertCompleteSearchForMutation(
  searchedScripts: number,
  failedScripts: number,
): void {
  if (failedScripts > 0) {
    const total = searchedScripts + failedScripts;
    throw new ToolError(
      'CDP_ERROR',
      searchedScripts === 0
        ? `Source search failed across all ${failedScripts} candidate script(s); no breakpoint was set.`
        : `Source search was incomplete (${failedScripts} of ${total} candidate script(s) failed to search); no breakpoint was set to avoid targeting the wrong occurrence. Narrow urlFilter or pass scriptId/url with lineNumber.`,
      {retryable: true},
    );
  }
}
