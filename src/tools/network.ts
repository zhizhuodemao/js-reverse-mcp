/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  type NetworkExportPart,
  exportNetworkRequestPart,
} from '../domains/network/networkCodec.js';
import {
  listNetworkRequestsView,
  readNetworkRequestDetail,
  traceSetCookieFlow,
} from '../domains/network/networkQueries.js';
import {
  renderNetworkRequestDetail,
  renderNetworkRequestList,
  renderSetCookieFlow,
} from '../domains/network/renderNetwork.js';
import {zod} from '../third_party/index.js';

import {ToolCategory} from './categories.js';
import {
  createToolOutputSchema,
  defineTool,
  PAGINATION_OUTPUT_SCHEMA,
  paginationSchema,
  type Context,
} from './ToolDefinition.js';

// Resource types as string literals (Playwright returns string from resourceType())
const FILTERABLE_RESOURCE_TYPES = [
  'document',
  'stylesheet',
  'image',
  'media',
  'font',
  'script',
  'texttrack',
  'xhr',
  'fetch',
  'prefetch',
  'eventsource',
  'websocket',
  'manifest',
  'signedexchange',
  'ping',
  'cspviolationreport',
  'preflight',
  'other',
] as const;

// HTTP request methods for filtering (matched case-insensitively against
// request.method()).
const HTTP_METHODS = [
  'GET',
  'POST',
  'PUT',
  'DELETE',
  'PATCH',
  'HEAD',
  'OPTIONS',
] as const;

const NETWORK_EXPORT_PARTS = [
  'all',
  'responseHeaders',
  'responseBody',
  'requestBody',
  'queryParams',
] as const;

function createNetworkReadContext(context: Context) {
  return {
    getNetworkRequests: () => context.getNetworkRequests(),
    getNetworkRequestById: (reqid: number) =>
      context.getNetworkRequestById(reqid),
    getNetworkRequestStableId: (
      req: ReturnType<typeof context.getNetworkRequestById>,
    ) => context.getNetworkRequestStableId(req),
    isDebuggerPaused: () => context.debuggerContext.isPaused(),
  };
}

export const listNetworkRequests = defineTool({
  name: 'list_network_requests',
  description: `Lists and filters captured HTTP(S) requests for the selected page, or traces oldest-first response Set-Cookie updates for an exact cookieName. Read-only. Capture starts on attachment and is not retroactive; retained requests survive navigation in a 5000-request FIFO queue. Filters combine with AND; multiple values within methods or resourceTypes combine with OR. cookieName inspects response Set-Cookie headers only (including HttpOnly/Secure/SameSite) and never outbound Cookie headers. Represents HTTP upgrade requests only, not WebSocket frames.`,
  annotations: {
    title: 'List Network Requests',
    category: ToolCategory.NETWORK,
    readOnlyHint: true,
  },
  capabilities: ['network', 'devtools-ui'],
  outputSchema: createToolOutputSchema({
    requests: zod.array(zod.record(zod.string(), zod.unknown())).optional(),
    cookieFlow: zod.array(zod.record(zod.string(), zod.unknown())).optional(),
    pagination: PAGINATION_OUTPUT_SCHEMA,
  }),
  schema: {
    ...paginationSchema,
    methods: zod
      .array(zod.enum(HTTP_METHODS))
      .optional()
      .describe(
        'HTTP verbs to match (case-insensitive, OR-ed). Distinct from resourceTypes.',
      ),
    resourceTypes: zod
      .array(zod.enum(FILTERABLE_RESOURCE_TYPES))
      .optional()
      .describe('Resource categories to match (OR-ed). Distinct from methods.'),
    urlFilter: zod
      .string()
      .optional()
      .describe('Case-insensitive substring matched against request URLs.'),
    cookieName: zod
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        'Exact cookie name matched against response Set-Cookie headers (oldest-first). Does not match outbound Cookie request headers.',
      ),
  },
  handler: async (request, response, context) => {
    const readContext = createNetworkReadContext(context);
    const data = await context.getDevToolsData();
    const networkRequestIdInDevToolsUI = data?.cdpRequestId
      ? context.resolveCdpRequestId(data.cdpRequestId)
      : undefined;
    const pagination =
      request.params.pageSize !== undefined ||
      request.params.pageIdx !== undefined
        ? {
            pageSize: request.params.pageSize,
            pageIdx: request.params.pageIdx,
          }
        : undefined;
    const filterOptions = {
      methods: request.params.methods,
      resourceTypes: request.params.resourceTypes,
      urlFilter: request.params.urlFilter,
      pagination,
      networkRequestIdInDevToolsUI,
    };

    const rendered = request.params.cookieName
      ? renderSetCookieFlow(
          await traceSetCookieFlow(
            readContext,
            request.params.cookieName,
            filterOptions,
          ),
        )
      : renderNetworkRequestList(
          await listNetworkRequestsView(readContext, filterOptions),
        );
    for (const line of rendered.lines) {
      response.appendResponseLine(line);
    }
    response.setSummary?.(rendered.summary);
    response.setStructuredContent(rendered.data);
  },
});

export const getNetworkRequest = defineTool({
  name: 'get_network_request',
  description:
    'Returns bounded inline details (timing, headers, Set-Cookie previews, request/response body previews, redirect chain, failure status) for one retained HTTP(S) request by reqid. Read-only. Inline headers and bodies are truncated at 4096 bytes and sensitive headers may be redacted; pending requests omit response data.',
  annotations: {
    title: 'Get Network Request',
    category: ToolCategory.NETWORK,
    readOnlyHint: true,
  },
  capabilities: ['network'],
  outputSchema: createToolOutputSchema({
    request: zod.record(zod.string(), zod.unknown()),
  }),
  schema: {
    reqid: zod
      .number()
      .int()
      .positive()
      .describe('Stable positive request ID from list_network_requests.'),
  },
  handler: async (request, response, context) => {
    const detail = await readNetworkRequestDetail(
      createNetworkReadContext(context),
      request.params.reqid,
    );
    const rendered = renderNetworkRequestDetail(detail);
    for (const line of rendered.lines) {
      response.appendResponseLine(line);
    }
    response.setSummary?.(rendered.summary);
    response.setStructuredContent(rendered.data);
  },
});

export const saveNetworkRequest = defineTool({
  name: 'save_network_request',
  description:
    'Exports exact, unredacted, non-truncated data for one retained HTTP(S) request to a local file. Subject to --allowedRoots when configured. Fails with PRECONDITION_FAILED if response-side data is requested while the request is still pending.',
  annotations: {
    title: 'Save Network Request',
    category: ToolCategory.NETWORK,
    readOnlyHint: false,
  },
  capabilities: ['network'],
  outputSchema: createToolOutputSchema({
    reqid: zod.number().int().positive(),
    export: zod.object({
      part: zod.enum(NETWORK_EXPORT_PARTS),
      filename: zod.string(),
      byteLength: zod.number().int(),
    }),
  }),
  schema: {
    reqid: zod
      .number()
      .int()
      .positive()
      .describe('Stable positive request ID from list_network_requests.'),
    filePath: zod
      .string()
      .describe(
        'Destination path, absolute or relative to the server working directory. Subject to --allowedRoots.',
      ),
    part: zod
      .enum(NETWORK_EXPORT_PARTS)
      .default('all')
      .describe(
        'Data slice to write: "all" (JSON bundle), "responseHeaders" (full headers + repeated Set-Cookie), "responseBody" (raw bytes), "requestBody" (raw bytes), or "queryParams" (parsed JSON). Defaults to "all".',
      ),
    confirmOverwrite: zod
      .boolean()
      .default(false)
      .describe(
        'Must be true to overwrite an existing filePath. New files do not require confirmation.',
      ),
  },
  handler: async (request, response, context) => {
    const networkRequest = context.getNetworkRequestById(request.params.reqid);
    const part = request.params.part as NetworkExportPart;
    const exported = await exportNetworkRequestPart(networkRequest, part, {
      debuggerPaused: context.debuggerContext.isPaused(),
    });
    const file = await context.saveFile(
      exported.data,
      request.params.filePath,
      {confirmOverwrite: request.params.confirmOverwrite},
    );
    response.appendResponseLine(
      `${exported.summary} Saved ${part} to ${file.filename}.`,
    );
    response.setStructuredContent({
      reqid: request.params.reqid,
      export: {
        part,
        filename: file.filename,
        byteLength: exported.data.length,
      },
    });
  },
});

export const clearNetworkRequests = defineTool({
  name: 'clear_network_requests',
  description: `Irreversibly discards the in-memory HTTP(S) request queue, cached response bodies, and initiator maps for the selected page. Does not alter cookies, HTTP cache, site storage, or WebSocket capture. Previously issued reqids are never reused.`,
  annotations: {
    title: 'Clear Network Requests',
    category: ToolCategory.NETWORK,
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
  },
  outputSchema: createToolOutputSchema({
    requestCount: zod.number().int(),
    reclaimedBytes: zod.number().int(),
  }),
  schema: {},
  handler: async (_request, response, context) => {
    const {requestCount, reclaimedBytes} = context.clearNetworkRequests();
    response.appendResponseLine(
      `Cleared ${requestCount} network request${
        requestCount === 1 ? '' : 's'
      } for the selected page.`,
    );
    response.appendResponseLine(
      `Released ${reclaimedBytes} bytes of cached response bodies.`,
    );
    response.appendResponseLine('Request initiator data cleared.');
    response.appendResponseLine(
      'reqids are not reused — newly collected requests continue from the previous high-water mark.',
    );
    response.setStructuredContent({requestCount, reclaimedBytes});
  },
});

export const setBlockedUrls = defineTool({
  name: 'set_blocked_urls',
  description:
    'Replaces the CDP Network.setBlockedURLs wildcard pattern list on the selected page (e.g. ["*anti-debug*", "*analytics*"]). Pass an empty array [] to clear all blocked URLs. Affects future requests on the selected page only.',
  annotations: {
    title: 'Set Blocked URLs',
    category: ToolCategory.NETWORK,
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
  },
  capabilities: ['network'],
  outputSchema: createToolOutputSchema({
    urls: zod.array(zod.string()),
    count: zod.number().int(),
  }),
  schema: {
    urls: zod
      .array(zod.string().trim().min(1))
      .describe(
        'Complete list of CDP URL wildcard patterns to block on the selected page. Replaces any prior list; pass [] to unblock all.',
      ),
  },
  handler: async (request, response, context) => {
    const blocked = await context.setBlockedUrls(request.params.urls);
    if (blocked.length === 0) {
      response.appendResponseLine('Cleared all blocked URL patterns.');
    } else {
      response.appendResponseLine(
        `Blocking ${blocked.length} URL pattern(s) on the selected page:`,
      );
      for (const pattern of blocked) {
        response.appendResponseLine(`- ${pattern}`);
      }
    }
    response.setStructuredContent({urls: blocked, count: blocked.length});
  },
});
