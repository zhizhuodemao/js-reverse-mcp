/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {WebSocketFrame} from '../../WebSocketCollector.js';

export type SizeCategory = 'tiny' | 'small' | 'medium' | 'large' | 'xlarge';

/**
 * Message group with simplified grouping key: Direction + Head4B + SizeCategory
 */
export interface MessageGroupV2 {
  id: string; // A, B, C, ...
  direction: 'sent' | 'received';
  head4B: string; // First 4 bytes as hex
  sizeCategory: SizeCategory;
  count: number;
  minSize: number;
  maxSize: number;
  hint: string; // Guessed type based on head4B
  sampleIndices: number[]; // Sample frame indices
}

/**
 * Traffic summary for a WebSocket connection
 */
export interface TrafficSummary {
  wsid: number;
  url: string;
  durationMs: number;
  totalFrames: number;
  sentCount: number;
  receivedCount: number;
  groups: MessageGroupV2[];
  // Map from group ID to frame indices for quick lookup
  groupToIndices: Map<string, number[]>;
}

/**
 * Base64 to Hex string (first N bytes)
 */
function base64ToHex(base64: string, maxBytes = 4): string {
  try {
    const binary = atob(base64);
    let hex = '';
    for (let i = 0; i < binary.length && i < maxBytes; i++) {
      hex += binary.charCodeAt(i).toString(16).padStart(2, '0');
    }
    return hex;
  } catch {
    return '';
  }
}

/**
 * Get first 4 bytes as hex string
 */
export function getHead4B(payload: string, opcode: number): string {
  if (opcode === 2) {
    // CDP represents binary WebSocket payloads as base64.
    return base64ToHex(payload, 4);
  }
  // Text - convert first 4 chars to hex
  let hex = '';
  for (let i = 0; i < Math.min(payload.length, 4); i++) {
    hex += payload.charCodeAt(i).toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Get size category based on payload size
 */
function getSizeCategory(size: number): SizeCategory {
  if (size < 32) return 'tiny';
  if (size < 128) return 'small';
  if (size < 512) return 'medium';
  if (size < 2048) return 'large';
  return 'xlarge';
}

/**
 * Guess message type hint based on head 4 bytes
 */
function guessHintFromHead(head4B: string): string {
  if (!head4B) return '-';

  // Gzip magic number: 1f 8b
  if (head4B.startsWith('1f8b')) return 'Gzip';

  // Protobuf field markers (common patterns)
  // Field 1 varint: 08, Field 1 length-delimited: 0a
  // Field 2 varint: 10, Field 2 length-delimited: 12
  if (
    head4B.startsWith('08') ||
    head4B.startsWith('0a') ||
    head4B.startsWith('10') ||
    head4B.startsWith('12') ||
    head4B.startsWith('18') ||
    head4B.startsWith('1a') ||
    head4B.startsWith('20') ||
    head4B.startsWith('22')
  ) {
    return 'Protobuf';
  }

  // JSON: starts with { (0x7b) or [ (0x5b)
  if (head4B.startsWith('7b') || head4B.startsWith('5b')) return 'JSON';

  // MessagePack: fixmap (0x80-0x8f), fixarray (0x90-0x9f), fixstr (0xa0-0xbf)
  const firstByte = parseInt(head4B.slice(0, 2), 16);
  if (firstByte >= 0x80 && firstByte <= 0xbf) return 'MsgPack';

  // Zstd magic: 28 b5 2f fd
  if (head4B === '28b52ffd') return 'Zstd';

  // WebSocket ping/pong (text based)
  if (head4B === '70696e67') return 'ping'; // "ping"
  if (head4B === '706f6e67') return 'pong'; // "pong"

  return '-';
}

/**
 * Generate group ID (A, B, C, ... Z, AA, AB, ...)
 */
function generateGroupId(index: number): string {
  let id = '';
  let n = index;
  do {
    id = String.fromCharCode(65 + (n % 26)) + id;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return id;
}

// ============================================================================
// V2 Analysis Functions
// ============================================================================

/**
 * Registers a frame's group signature in the connection's persistent ID map on
 * arrival so group IDs stay permanently stable even after frame eviction.
 */
export function registerWebSocketFrameSignature(
  groupIdRegistry: Map<string, string>,
  frame: Pick<
    WebSocketFrame,
    'direction' | 'opcode' | 'payloadData' | 'payloadBytes'
  >,
): string {
  const head4B = getHead4B(frame.payloadData, frame.opcode);
  const sizeCategory = getSizeCategory(frame.payloadBytes);
  const key = `${frame.direction}:${head4B}:${sizeCategory}`;
  let id = groupIdRegistry.get(key);
  if (!id) {
    id = generateGroupId(groupIdRegistry.size);
    groupIdRegistry.set(key, id);
  }
  return id;
}

/**
 * Analyze WebSocket frames with new grouping strategy: Direction + Head4B + SizeCategory
 */
export function analyzeWebSocketFramesV2(
  frames: WebSocketFrame[],
  wsid: number,
  url: string,
  frameIndices?: number[],
  groupIdRegistry?: Map<string, string>,
): TrafficSummary {
  const sentCount = frames.filter(f => f.direction === 'sent').length;
  const receivedCount = frames.filter(f => f.direction === 'received').length;

  // Calculate duration
  let durationMs = 0;
  if (frames.length > 1) {
    const firstTimestamp = frames[0].timestamp;
    const lastTimestamp = frames[frames.length - 1].timestamp;
    durationMs = lastTimestamp - firstTimestamp;
  }

  // Group by (direction, head4B, sizeCategory)
  const groupMap = new Map<
    string,
    {
      direction: 'sent' | 'received';
      head4B: string;
      sizeCategory: SizeCategory;
      indices: number[];
      minSize: number;
      maxSize: number;
    }
  >();

  frames.forEach((frame, index) => {
    const frameIndex = frameIndices?.[index] ?? frame.index;
    const head4B = getHead4B(frame.payloadData, frame.opcode);
    const size = frame.payloadBytes;
    const sizeCategory = getSizeCategory(size);
    const key = `${frame.direction}:${head4B}:${sizeCategory}`;

    if (!groupMap.has(key)) {
      groupMap.set(key, {
        direction: frame.direction,
        head4B,
        sizeCategory,
        indices: [],
        minSize: size,
        maxSize: size,
      });
    }

    const group = groupMap.get(key)!;
    group.indices.push(frameIndex);
    group.minSize = Math.min(group.minSize, size);
    group.maxSize = Math.max(group.maxSize, size);
  });

  // Assign stable group IDs using a persistent per-connection registry when
  // available (surviving 10,000-frame eviction), falling back to first-seen
  // signature order. Display groups sorted by count desc.
  const registry = groupIdRegistry ?? new Map<string, string>();
  const groupEntries = Array.from(groupMap.entries()).map(([key, group]) => {
    let id = registry.get(key);
    if (!id) {
      id = generateGroupId(registry.size);
      registry.set(key, id);
    }
    return {id, group};
  });
  groupEntries.sort((a, b) => b.group.indices.length - a.group.indices.length);

  const groups: MessageGroupV2[] = [];
  const groupToIndices = new Map<string, number[]>();

  for (const {id, group} of groupEntries) {
    const hint = guessHintFromHead(group.head4B);

    // Take first 3 as samples
    const sampleIndices = group.indices.slice(0, 3);

    groups.push({
      id,
      direction: group.direction,
      head4B: group.head4B,
      sizeCategory: group.sizeCategory,
      count: group.indices.length,
      minSize: group.minSize,
      maxSize: group.maxSize,
      hint,
      sampleIndices,
    });

    groupToIndices.set(id, group.indices);
  }

  return {
    wsid,
    url,
    durationMs,
    totalFrames: frames.length,
    sentCount,
    receivedCount,
    groups,
    groupToIndices,
  };
}
