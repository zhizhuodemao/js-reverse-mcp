/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {analyzeWebSocketFramesV2} from '../domains/websocket/analyzeTraffic.js';
import {
  formatGroupMessages,
  formatRecentMessages,
  formatTrafficSummary,
  formatWebSocketConnectionShort,
  formatWebSocketFrameDetail,
} from '../domains/websocket/renderWebSocket.js';
import {zod} from '../third_party/index.js';
import {ToolError} from '../ToolError.js';
import {
  paginateOrThrow,
  renderPaginationInfoLines,
} from '../utils/pagination.js';

import {ToolCategory} from './categories.js';
import {
  createToolOutputSchema,
  defineTool,
  PAGINATION_OUTPUT_SCHEMA,
} from './ToolDefinition.js';

const DIRECTION_OPTIONS: readonly ['sent', 'received'] = ['sent', 'received'];

export const listWebSocketConnections = defineTool({
  name: 'list_websocket_connections',
  description:
    'Lists captured WebSocket connections for the selected page with stable wsids, status, and frame counts. Read-only. WebSocket capture starts lazily on first WebSocket tool use and is not retroactive.',
  annotations: {
    title: 'List WebSocket Connections',
    category: ToolCategory.NETWORK,
    readOnlyHint: true,
  },
  capabilities: ['websocket'],
  outputSchema: createToolOutputSchema({
    connections: zod.array(
      zod.object({
        wsid: zod.number().int().positive(),
        url: zod.string(),
        status: zod.string(),
        frameCount: zod.number().int(),
        version: zod.number().int(),
      }),
    ),
    pagination: PAGINATION_OUTPUT_SCHEMA,
    captureJustStarted: zod.literal(true).optional(),
    totalUnfiltered: zod.number().int().optional(),
  }),
  schema: {
    urlFilter: zod
      .string()
      .optional()
      .describe('Case-insensitive substring matched against WebSocket URLs.'),
    includePreservedConnections: zod
      .boolean()
      .default(false)
      .optional()
      .describe(
        'Include WebSocket connections preserved from up to the last three navigations (default: false).',
      ),
    pageSize: zod
      .number()
      .int()
      .positive()
      .optional()
      .describe('Maximum connections per page (default: 10).'),
    pageIdx: zod
      .number()
      .int()
      .min(0)
      .optional()
      .describe('Zero-based page index (default: 0).'),
  },
  handler: async (request, response, context) => {
    const captureJustStarted =
      context.consumeWebSocketCaptureJustStarted?.() ?? false;
    const allConnections = context.getWebSocketConnections(
      request.params.includePreservedConnections,
    );
    let connections = allConnections;
    if (request.params.urlFilter) {
      const filterPattern = request.params.urlFilter.toLowerCase();
      connections = connections.filter(ws =>
        ws.connection.url.toLowerCase().includes(filterPattern),
      );
    }
    const filteredOut =
      Boolean(request.params.urlFilter) &&
      connections.length < allConnections.length;

    const paginated = paginateOrThrow(
      connections,
      {
        pageSize: request.params.pageSize,
        pageIdx: request.params.pageIdx,
      },
      {defaultPageSize: 10},
    );

    response.appendResponseLine('## WebSocket connections');
    if (captureJustStarted) {
      response.appendResponseLine(
        'WebSocket capture started on this call (connections opened earlier are not retroactively captured).',
      );
    }
    if (filteredOut) {
      response.appendResponseLine(
        `Matched ${connections.length} of ${allConnections.length} captured connection(s).`,
      );
    }
    if (connections.length) {
      for (const line of renderPaginationInfoLines(paginated)) {
        response.appendResponseLine(line);
      }
      for (const ws of paginated.items) {
        response.appendResponseLine(
          formatWebSocketConnectionShort(ws, context.getWebSocketStableId(ws)),
        );
      }
    } else {
      response.appendResponseLine('<no WebSocket connections found>');
    }

    const openCount = connections.filter(
      ws => ws.connection.status === 'open',
    ).length;
    const connWord = connections.length === 1 ? 'connection' : 'connections';
    const summaryParts = [`${connections.length} ${connWord}`];
    if (openCount > 0) {
      summaryParts.push(`${openCount} open`);
    }
    if (filteredOut) {
      summaryParts.push(`${allConnections.length} unfiltered`);
    }
    if (captureJustStarted) {
      summaryParts.push('capture just started');
    }
    response.setSummary?.(summaryParts.join(', '));

    response.setStructuredContent({
      connections: paginated.items.map(ws => ({
        wsid: context.getWebSocketStableId(ws),
        url: ws.connection.url,
        status: ws.connection.status,
        frameCount: ws.frames.length,
        version: ws.version,
      })),
      pagination: paginated.meta,
      ...(captureJustStarted ? {captureJustStarted: true} : {}),
      ...(filteredOut ? {totalUnfiltered: allConnections.length} : {}),
    });
  },
});

export const getWebSocketMessages = defineTool({
  name: 'get_websocket_messages',
  description: `Reads retained bidirectional frames or payload-pattern groups for one WebSocket connection by wsid. Read-only. Capture is lazy and non-retroactive; retained frames are evicted under count/byte budgets and keep monotonic stable frame indices. Inline payloads are bounded to 10,000 characters.`,
  annotations: {
    title: 'Get WebSocket Messages',
    category: ToolCategory.NETWORK,
    readOnlyHint: true,
  },
  capabilities: ['websocket'],
  outputSchema: createToolOutputSchema({
    frames: zod.array(zod.record(zod.string(), zod.unknown())).optional(),
    frame: zod.record(zod.string(), zod.unknown()).optional(),
    groups: zod.array(zod.record(zod.string(), zod.unknown())).optional(),
    frameIndices: zod.array(zod.number().int()).optional(),
    wsid: zod.number().int().positive(),
    url: zod.string().optional(),
    version: zod.number().int().optional(),
    groupId: zod.string().optional(),
    totalFrames: zod.number().int().optional(),
    sentCount: zod.number().int().optional(),
    receivedCount: zod.number().int().optional(),
    pagination: PAGINATION_OUTPUT_SCHEMA.optional(),
  }),
  schema: {
    wsid: zod
      .number()
      .int()
      .positive()
      .describe(
        'Stable WebSocket connection ID from list_websocket_connections.',
      ),
    analyze: zod
      .boolean()
      .optional()
      .default(false)
      .describe(
        'Group retained frames by payload pattern/fingerprint. Mutually exclusive with frameIndex, groupId, and includePayload.',
      ),
    frameIndex: zod
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'Return one retained frame by stable frame index (not page-relative offset). Mutually exclusive with analyze, groupId, direction, includePayload, pageSize, and pageIdx.',
      ),
    direction: zod
      .enum(DIRECTION_OPTIONS)
      .optional()
      .describe(
        'Restrict frame listing, group listing, or pattern analysis to "sent" or "received" frames. Invalid with frameIndex.',
      ),
    groupId: zod
      .string()
      .optional()
      .describe(
        'List retained frames belonging to a pattern group ID (e.g. A, B, C). Grouping is computed over the same direction filter. Mutually exclusive with analyze and frameIndex.',
      ),
    includePayload: zod
      .boolean()
      .default(false)
      .optional()
      .describe(
        'Include payload previews (up to 10,000 chars) for frames on the current page in frame-list or group-list mode. Invalid with analyze or frameIndex.',
      ),
    pageSize: zod
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        'Items per page (frames or analysis groups; default: 10). Invalid with frameIndex.',
      ),
    pageIdx: zod
      .number()
      .int()
      .min(0)
      .optional()
      .describe('Zero-based page index (default: 0). Invalid with frameIndex.'),
  },
  handler: async (request, response, context) => {
    const {
      wsid,
      analyze,
      frameIndex,
      direction,
      groupId: rawGroupId,
      includePayload,
      pageSize: rawPageSize,
      pageIdx: rawPageIdx,
    } = request.params;

    if (frameIndex !== undefined) {
      if (
        analyze ||
        rawGroupId !== undefined ||
        direction !== undefined ||
        includePayload ||
        rawPageSize !== undefined ||
        rawPageIdx !== undefined
      ) {
        throw new ToolError(
          'INVALID_ARGUMENT',
          'frameIndex cannot be combined with analyze, groupId, direction, includePayload, pageSize, or pageIdx.',
        );
      }
    }
    if (analyze && (rawGroupId !== undefined || includePayload)) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        'analyze=true cannot be combined with groupId or includePayload.',
      );
    }

    const ws = context.getWebSocketById(wsid);

    // Mode: Single frame detail
    if (frameIndex !== undefined) {
      const frame = ws.frames.find(item => item.index === frameIndex);
      if (!frame) {
        const retainedRange =
          ws.frames.length > 0
            ? `${ws.frames[0].index}-${ws.frames[ws.frames.length - 1].index}`
            : 'none';
        throw new ToolError(
          'NOT_FOUND',
          `Frame index ${frameIndex} is not retained. Retained stable frame range: ${retainedRange} (${ws.frames.length} frames).`,
        );
      }
      const lines = formatWebSocketFrameDetail(frame, frameIndex);
      for (const line of lines) {
        response.appendResponseLine(line);
      }
      response.setStructuredContent({
        wsid,
        frame: {
          index: frame.index,
          direction: frame.direction,
          timestamp: frame.timestamp,
          opcode: frame.opcode,
          payloadBytes: frame.payloadBytes,
          payloadData: frame.payloadData.slice(0, 10_000),
          truncated: frame.payloadData.length > 10_000,
        },
      });
      return;
    }

    const getFilteredFrames = () => {
      const selectedFrames = ws.frames.filter(
        frame => !direction || frame.direction === direction,
      );
      return {
        frames: selectedFrames,
        frameIndices: selectedFrames.map(frame => frame.index),
      };
    };

    const pageSize = rawPageSize ?? 10;
    const pageIdx = rawPageIdx ?? 0;

    // Mode: Analyze / group by pattern
    if (analyze) {
      const {frames, frameIndices} = getFilteredFrames();

      const summary = analyzeWebSocketFramesV2(
        frames,
        wsid,
        ws.connection.url,
        frameIndices,
        ws.groupIds,
      );
      if (!direction) {
        context.cacheTrafficSummary(wsid, ws.version, summary);
      }

      const groupPage = paginateOrThrow(
        summary.groups,
        {pageSize, pageIdx},
        {defaultPageSize: 10},
      );
      const lines = formatTrafficSummary({
        ...summary,
        groups: [...groupPage.items],
      });
      for (const line of lines) {
        response.appendResponseLine(line);
      }
      response.appendResponseLine(
        `Showing groups ${groupPage.startIndex + 1}-${groupPage.endIndex} of ${summary.groups.length}.`,
      );
      response.setStructuredContent({
        wsid: summary.wsid,
        url: summary.url,
        version: ws.version,
        totalFrames: summary.totalFrames,
        sentCount: summary.sentCount,
        receivedCount: summary.receivedCount,
        groups: groupPage.items.map(group => ({...group})),
        pagination: groupPage.meta,
      });
      return;
    }

    const {frames, frameIndices} = getFilteredFrames();

    // Mode: With groupId - show group-specific messages
    if (rawGroupId) {
      const groupId = rawGroupId.toUpperCase();

      let summary = direction
        ? undefined
        : context.getCachedTrafficSummary(wsid, ws.version);

      if (!summary) {
        summary = analyzeWebSocketFramesV2(
          frames,
          wsid,
          ws.connection.url,
          frameIndices,
          ws.groupIds,
        );
        if (!direction) {
          context.cacheTrafficSummary(wsid, ws.version, summary);
        }
      }

      const indices = summary.groupToIndices.get(groupId);
      if (!indices || indices.length === 0) {
        throw new ToolError(
          'NOT_FOUND',
          `WebSocket group ${groupId} was not found. Available groups: ${summary.groups.map(group => group.id).join(', ') || 'none'}.`,
        );
      }

      let filteredIndices = indices;
      if (direction) {
        const framesByIndex = new Map(
          ws.frames.map(frame => [frame.index, frame]),
        );
        filteredIndices = indices.filter(idx => {
          const frame = framesByIndex.get(idx);
          return frame && frame.direction === direction;
        });
      }

      const framePage = paginateOrThrow(
        filteredIndices,
        {pageSize, pageIdx},
        {defaultPageSize: 10},
      );
      const lines = formatGroupMessages(ws.frames, filteredIndices, groupId, {
        pageSize,
        pageIdx,
      });
      for (const line of lines) {
        response.appendResponseLine(line);
      }
      let payloadFrames: Array<Record<string, unknown>> | undefined;
      if (includePayload) {
        const framesByIndex = new Map(
          ws.frames.map(frame => [frame.index, frame]),
        );
        payloadFrames = [];
        for (const index of framePage.items) {
          const frame = framesByIndex.get(index);
          if (frame) {
            for (const line of formatWebSocketFrameDetail(frame, index)) {
              response.appendResponseLine(line);
            }
            payloadFrames.push({
              index: frame.index,
              direction: frame.direction,
              timestamp: frame.timestamp,
              opcode: frame.opcode,
              payloadBytes: frame.payloadBytes,
              payloadData: frame.payloadData.slice(0, 10_000),
              truncated: frame.payloadData.length > 10_000,
            });
          }
        }
      }
      response.setStructuredContent({
        wsid,
        version: ws.version,
        groupId,
        frameIndices: [...framePage.items],
        ...(payloadFrames ? {frames: payloadFrames} : {}),
        pagination: framePage.meta,
      });
      return;
    }

    // Mode: Default - show recent messages
    response.appendResponseLine(`## Recent Messages (wsid=${wsid})`);

    const framePage = paginateOrThrow(
      frames,
      {pageSize, pageIdx},
      {defaultPageSize: 10},
    );

    const lines = formatRecentMessages(frames, {
      pageSize,
      pageIdx,
      frameIndices,
    });
    for (const line of lines) {
      response.appendResponseLine(line);
    }
    const pageFrames = framePage.items;
    if (includePayload) {
      for (const frame of pageFrames) {
        for (const line of formatWebSocketFrameDetail(frame, frame.index)) {
          response.appendResponseLine(line);
        }
      }
    }
    response.setStructuredContent({
      wsid,
      version: ws.version,
      frames: pageFrames.map(frame => ({
        index: frame.index,
        direction: frame.direction,
        timestamp: frame.timestamp,
        opcode: frame.opcode,
        payloadBytes: frame.payloadBytes,
        ...(includePayload
          ? {
              payloadData: frame.payloadData.slice(0, 10_000),
              truncated: frame.payloadData.length > 10_000,
            }
          : {}),
      })),
      pagination: framePage.meta,
    });
  },
});
