/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  WebSocketConnection,
  WebSocketData,
  WebSocketFrame,
} from '../../WebSocketCollector.js';

import {getHead4B, type TrafficSummary} from './analyzeTraffic.js';

const PAYLOAD_SIZE_LIMIT = 5000;

/**
 * Format a WebSocket connection for short list display.
 */
export function formatWebSocketConnectionShort(
  ws: WebSocketData,
  id: number,
): string {
  const statusBadge = getStatusBadge(ws.connection.status);
  const frameCount = ws.frames.length;
  const sentCount = ws.frames.filter(f => f.direction === 'sent').length;
  const receivedCount = ws.frames.filter(
    f => f.direction === 'received',
  ).length;

  // Detect whether binary frames are present
  const hasBinary = ws.frames.some(f => f.opcode === 2);
  const binaryHint = hasBinary ? ' [binary]' : '';

  return `wsid=${id} ${ws.connection.url} ${statusBadge} (${frameCount} frames: ↑${sentCount} ↓${receivedCount})${binaryHint}`;
}

/**
 * Format a single frame in detail.
 */
export function formatWebSocketFrameDetail(
  frame: WebSocketFrame,
  index: number = frame.index,
): string[] {
  const lines: string[] = [];

  const directionIcon = frame.direction === 'sent' ? '↑' : '↓';
  const directionLabel = frame.direction === 'sent' ? 'SENT' : 'RECEIVED';

  lines.push(`## Frame ${index} (${directionIcon} ${directionLabel})`);
  lines.push(`Direction: ${frame.direction}`);
  lines.push(`Timestamp: ${formatTimestamp(frame.timestamp)}`);
  lines.push(`Opcode: ${frame.opcode} (${getOpcodeLabel(frame.opcode)})`);
  lines.push(`### Payload`);
  lines.push(
    formatPayload(frame.payloadData, frame.opcode, PAYLOAD_SIZE_LIMIT * 2),
  );

  return lines;
}

function getStatusBadge(status: WebSocketConnection['status']): string {
  switch (status) {
    case 'connecting':
      return '[connecting]';
    case 'open':
      return '[open]';
    case 'closed':
      return '[closed]';
    default:
      return '[unknown]';
  }
}

function getOpcodeLabel(opcode: number): string {
  switch (opcode) {
    case 1:
      return 'text';
    case 2:
      return 'binary';
    case 8:
      return 'close';
    case 9:
      return 'ping';
    case 10:
      return 'pong';
    default:
      return `opcode:${opcode}`;
  }
}

function formatTimestamp(timestamp: number): string {
  const date = new Date(timestamp);
  return date.toISOString();
}

function formatPayload(
  payload: string,
  opcode: number,
  sizeLimit: number = PAYLOAD_SIZE_LIMIT,
): string {
  if (opcode === 2) {
    // Binary data
    const truncated = payload.length > sizeLimit;
    const displayPayload = truncated ? payload.slice(0, sizeLimit) : payload;
    const payloadBytes = Buffer.from(payload, 'base64').length;
    return `<binary: ${payloadBytes} bytes>${truncated ? ' (base64 preview truncated)' : ''}\n${displayPayload}`;
  }

  // Text data - try to format as JSON if possible
  let formattedPayload = payload;
  let prefix = '';

  try {
    const parsed = JSON.parse(payload);
    formattedPayload = JSON.stringify(parsed);
    if (formattedPayload.length < payload.length) {
      prefix = '<JSON payload compacted for inline preview>\n';
    }
  } catch {
    // Not JSON, use raw payload
  }

  if (formattedPayload.length > sizeLimit) {
    return `${prefix}${formattedPayload.slice(0, sizeLimit)}... <truncated ${formattedPayload.length - sizeLimit} chars>`;
  }

  return `${prefix}${formattedPayload}`;
}

/**
 * Format duration in human-readable format
 */
function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.floor((ms % 60000) / 1000);
  return `${minutes}m ${seconds}s`;
}

/**
 * Format time delta relative to base time
 */
function formatTimeDelta(deltaMs: number): string {
  if (deltaMs < 1000) return `+${deltaMs}ms`;
  if (deltaMs < 60000) return `+${(deltaMs / 1000).toFixed(1)}s`;
  const minutes = Math.floor(deltaMs / 60000);
  const seconds = Math.floor((deltaMs % 60000) / 1000);
  return `+${minutes}m${seconds}s`;
}

/**
 * Format size in human-readable format
 */
function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

/**
 * Format traffic summary as markdown table
 */
export function formatTrafficSummary(summary: TrafficSummary): string[] {
  const lines: string[] = [];

  lines.push(`## WebSocket Traffic Summary (wsid=${summary.wsid})`);
  lines.push(
    `Duration: ${formatDuration(summary.durationMs)} | Total: ${summary.totalFrames} frames (↑${summary.sentCount} sent, ↓${summary.receivedCount} received)`,
  );
  lines.push(``);

  if (summary.groups.length === 0) {
    lines.push(`<no messages>`);
    return lines;
  }

  lines.push(`| ID | Dir | Count | Head (4B) | Size Range | Hint | Samples |`);
  lines.push(`|----|-----|-------|-----------|------------|------|---------|`);

  for (const group of summary.groups) {
    const dir = group.direction === 'sent' ? '↑' : '↓';
    const head = group.head4B ? `\`${group.head4B}\`` : '-';
    const sizeRange =
      group.minSize === group.maxSize
        ? formatSize(group.minSize)
        : `${formatSize(group.minSize)}-${formatSize(group.maxSize)}`;
    const samples = `[${group.sampleIndices.join(', ')}]`;

    lines.push(
      `| ${group.id} | ${dir} | ${group.count} | ${head} | ${sizeRange} | ${group.hint} | ${samples} |`,
    );
  }

  return lines;
}

/**
 * Format messages for a specific group
 */
export function formatGroupMessages(
  frames: WebSocketFrame[],
  indices: number[],
  groupId: string,
  options?: {pageSize?: number; pageIdx?: number},
): string[] {
  const lines: string[] = [];
  const pageSize = options?.pageSize ?? 20;
  const pageIdx = options?.pageIdx ?? 0;
  const offset = pageIdx * pageSize;

  const paginatedIndices = indices.slice(offset, offset + pageSize);

  lines.push(`## Group ${groupId} Messages (${indices.length} items)`);

  if (paginatedIndices.length === 0) {
    lines.push(`<no messages in this page>`);
    return lines;
  }

  const framesByIndex = new Map(frames.map(frame => [frame.index, frame]));
  // Use first frame timestamp as base
  const baseTimestamp = framesByIndex.get(indices[0])?.timestamp ?? 0;
  lines.push(
    `Base: ${new Date(baseTimestamp).toISOString().split('T')[1].slice(0, 12)}`,
  );
  lines.push(``);

  lines.push(`| Idx | +Time | Size |`);
  lines.push(`|-----|-------|------|`);

  for (const idx of paginatedIndices) {
    const frame = framesByIndex.get(idx);
    if (!frame) continue;

    const deltaMs = frame.timestamp - baseTimestamp;
    const timeDelta = formatTimeDelta(deltaMs);
    const size = formatSize(frame.payloadBytes);

    lines.push(`| ${idx} | ${timeDelta} | ${size} |`);
  }

  if (indices.length > offset + pageSize) {
    lines.push(``);
    lines.push(
      `Showing ${offset + 1}-${offset + paginatedIndices.length} of ${indices.length}. Use pageIdx=${pageIdx + 1} for more.`,
    );
  }

  return lines;
}

/**
 * Format recent messages (no group filter)
 */
export function formatRecentMessages(
  frames: WebSocketFrame[],
  options?: {pageSize?: number; pageIdx?: number; frameIndices?: number[]},
): string[] {
  const lines: string[] = [];
  const pageSize = options?.pageSize ?? 20;
  const pageIdx = options?.pageIdx ?? 0;
  const offset = pageIdx * pageSize;

  const paginatedFrames = frames.slice(offset, offset + pageSize);

  lines.push(
    `Showing ${offset + 1}-${offset + paginatedFrames.length} of ${frames.length} frames`,
  );

  if (paginatedFrames.length === 0) {
    lines.push(`<no messages>`);
    return lines;
  }

  // Use first frame timestamp as base
  const baseTimestamp = frames[0]?.timestamp ?? 0;
  lines.push(``);

  lines.push(`| Idx | Dir | +Time | Size | Head (4B) |`);
  lines.push(`|-----|-----|-------|------|-----------|`);

  for (let i = 0; i < paginatedFrames.length; i++) {
    const frame = paginatedFrames[i];
    const frameIdx = options?.frameIndices?.[offset + i] ?? frame.index;
    const dir = frame.direction === 'sent' ? '↑' : '↓';
    const deltaMs = frame.timestamp - baseTimestamp;
    const timeDelta = formatTimeDelta(deltaMs);
    const size = formatSize(frame.payloadBytes);
    const head = getHead4B(frame.payloadData, frame.opcode);
    const headStr = head ? `\`${head}\`` : '-';

    lines.push(
      `| ${frameIdx} | ${dir} | ${timeDelta} | ${size} | ${headStr} |`,
    );
  }

  if (frames.length > offset + pageSize) {
    lines.push(``);
    lines.push(`Use pageIdx=${pageIdx + 1} for more.`);
  }

  return lines;
}
