/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import {Buffer} from 'node:buffer';

import {
  computeNetworkRequestExportHintsFromSnapshot,
  formatStatusFromObservedState,
  getFormattedHeaderEntries,
  getFormattedRequestBody,
  getFormattedRequestTiming,
  getFormattedResponseBody,
  getFormattedSetCookieEntries,
  getHeadersExcludingSetCookie,
  getRequestHeadersArray,
  getResponseHeadersArray,
  getResponseIfCompleted,
  getSetCookieFlowRequestLine,
  getSetCookieFlowValues,
  getSetCookieHeaders,
  getShortDescriptionForRequestAsync,
  getStatusFromRequestAsync,
  isRequestPending,
} from '../../formatters/networkFormatter.js';
import type {HTTPRequest} from '../../third_party/index.js';
import {ToolError} from '../../ToolError.js';
import {paginate} from '../../utils/pagination.js';
import type {PaginationOptions} from '../../utils/types.js';

export interface NetworkReadContext {
  getNetworkRequests(): HTTPRequest[];
  getNetworkRequestById(reqid: number): HTTPRequest;
  getNetworkRequestStableId(request: HTTPRequest): number;
  isDebuggerPaused(): boolean;
}

export interface NetworkPaginationMeta {
  pageIdx: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
  startIndex: number;
  endIndex: number;
}

export interface NetworkRequestDetailResult {
  reqid: number;
  url: string;
  method: string;
  resourceType: string;
  status: string;
  pending: boolean;
  debuggerPaused: boolean;
  timingLines: string[];
  requestHeaderLines: string[];
  requestBody?: string;
  responseHeaderLines: string[];
  setCookieLines: string[];
  responseBody?: string;
  failureText?: string;
  exportHints: string[];
  redirectChainLines: string[];
}

export interface NetworkRequestListItem {
  reqid: number;
  url: string;
  method: string;
  resourceType: string;
  status: string;
  pending: boolean;
  summaryLine: string;
}

export interface NetworkRequestListResult {
  items: NetworkRequestListItem[];
  pagination: NetworkPaginationMeta;
}

export interface SetCookieFlowItem {
  reqid: number;
  url: string;
  method: string;
  requestLine: string;
  setCookieValues: string[];
}

export interface SetCookieFlowResult {
  cookieName: string;
  totalMatches: number;
  items: SetCookieFlowItem[];
  pagination: NetworkPaginationMeta;
}

export interface NetworkFilterOptions {
  methods?: string[];
  resourceTypes?: string[];
  urlFilter?: string;
  pagination?: PaginationOptions;
  networkRequestIdInDevToolsUI?: number;
}

function applyNetworkFilters(
  requests: HTTPRequest[],
  options: NetworkFilterOptions,
): HTTPRequest[] {
  let filtered = requests;

  if (options.methods?.length) {
    const normalizedMethods = new Set(
      options.methods.map(method => method.toUpperCase()),
    );
    filtered = filtered.filter(request =>
      normalizedMethods.has(request.method().toUpperCase()),
    );
  }

  if (options.resourceTypes?.length) {
    const normalizedTypes = new Set(options.resourceTypes);
    filtered = filtered.filter(request =>
      normalizedTypes.has(request.resourceType()),
    );
  }

  if (options.urlFilter) {
    const filterPattern = options.urlFilter.toLowerCase();
    filtered = filtered.filter(request =>
      request.url().toLowerCase().includes(filterPattern),
    );
  }

  return filtered;
}

function paginateOrThrow<T>(
  data: readonly T[],
  pagination?: PaginationOptions,
): {items: readonly T[]; meta: NetworkPaginationMeta} {
  const result = paginate(data, pagination);
  if (result.invalidPage) {
    throw new ToolError(
      'INVALID_ARGUMENT',
      `pageIdx ${pagination?.pageIdx} is outside the available page range 0-${result.totalPages - 1}.`,
    );
  }
  return {
    items: result.items,
    meta: {
      pageIdx: result.currentPage,
      pageSize: pagination?.pageSize ?? 20,
      totalItems: data.length,
      totalPages: result.totalPages,
      hasNextPage: result.hasNextPage,
      hasPreviousPage: result.hasPreviousPage,
      startIndex: result.startIndex,
      endIndex: result.endIndex,
    },
  };
}

function getHeaderValueCaseInsensitive(
  headers: Record<string, string>,
  name: string,
): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      return value;
    }
  }
  return undefined;
}

function getRequestBodyByteLength(request: HTTPRequest): number {
  const buffer = request.postDataBuffer?.();
  if (buffer) {
    return buffer.length;
  }
  const text = request.postData?.();
  return text ? Buffer.byteLength(text, 'utf8') : 0;
}

/**
 * Reads one captured request detail in a single consistent pass.
 * Resolves the request ID once, awaits completed response metadata at most
 * once, and reuses the observed headers/status across rendering and hints.
 */
export async function readNetworkRequestDetail(
  context: NetworkReadContext,
  reqid: number,
): Promise<NetworkRequestDetailResult> {
  const httpRequest = context.getNetworkRequestById(reqid);
  const debuggerPaused = context.isDebuggerPaused();
  const pending = isRequestPending(httpRequest);
  const failure = httpRequest.failure();
  const httpResponse = pending
    ? null
    : await getResponseIfCompleted(httpRequest);

  const status = formatStatusFromObservedState({
    httpResponse,
    failure,
    pending,
    debuggerPaused,
  });

  const requestHeaders = await getRequestHeadersArray(httpRequest);
  const requestBody = await getFormattedRequestBody(httpRequest);

  const responseHeadersArray = httpResponse
    ? await getResponseHeadersArray(httpResponse)
    : [];
  const responseHeadersWithoutSetCookie =
    getHeadersExcludingSetCookie(responseHeadersArray);
  const setCookieHeaders = getSetCookieHeaders(responseHeadersArray);
  const responseBody = httpResponse
    ? await getFormattedResponseBody(httpResponse)
    : undefined;
  const sizes = httpResponse
    ? await httpRequest.sizes?.().catch(() => undefined)
    : undefined;

  const exportHints = computeNetworkRequestExportHintsFromSnapshot({
    reqid,
    url: httpRequest.url(),
    requestBodyByteLength: getRequestBodyByteLength(httpRequest),
    pending,
    debuggerPaused,
    requestHeaders,
    hasResponse: Boolean(httpResponse),
    responseHeadersWithoutSetCookie,
    setCookieHeaders,
    contentType: httpResponse
      ? getHeaderValueCaseInsensitive(httpResponse.headers(), 'content-type')
      : undefined,
    responseBodySize: sizes?.responseBodySize ?? 0,
  });

  const redirectChain: HTTPRequest[] = [];
  let current = httpRequest.redirectedFrom?.() ?? null;
  while (current) {
    redirectChain.push(current);
    current = current.redirectedFrom?.() ?? null;
  }
  const redirectChainLines: string[] = [];
  let indent = 0;
  for (const redirected of redirectChain.reverse()) {
    redirectChainLines.push(
      `${'  '.repeat(indent)}${await getShortDescriptionForRequestAsync(
        redirected,
        context.getNetworkRequestStableId(redirected),
        false,
        false,
        '',
        debuggerPaused,
      )}`,
    );
    indent++;
  }

  return {
    reqid,
    url: httpRequest.url(),
    method: httpRequest.method(),
    resourceType: httpRequest.resourceType(),
    status,
    pending,
    debuggerPaused,
    timingLines: getFormattedRequestTiming(httpRequest),
    requestHeaderLines: getFormattedHeaderEntries(requestHeaders),
    requestBody,
    responseHeaderLines: responseHeadersWithoutSetCookie.length
      ? getFormattedHeaderEntries(responseHeadersWithoutSetCookie)
      : [],
    setCookieLines: setCookieHeaders.length
      ? getFormattedSetCookieEntries(setCookieHeaders)
      : [],
    responseBody,
    failureText: failure?.errorText,
    exportHints,
    redirectChainLines,
  };
}

/**
 * Lists captured network requests newest-first without reading response bodies.
 */
export async function listNetworkRequestsView(
  context: NetworkReadContext,
  options: NetworkFilterOptions = {},
): Promise<NetworkRequestListResult> {
  const debuggerPaused = context.isDebuggerPaused();
  const filtered = applyNetworkFilters(context.getNetworkRequests(), options);
  // Newest requests first without mutating collector storage.
  const newestFirst = [...filtered].reverse();

  const {items: pageRequests, meta} = paginateOrThrow(
    newestFirst,
    options.pagination ?? {pageSize: 20, pageIdx: 0},
  );

  const items: NetworkRequestListItem[] = await Promise.all(
    pageRequests.map(async request => {
      const reqid = context.getNetworkRequestStableId(request);
      const selectedInDevTools = reqid === options.networkRequestIdInDevToolsUI;
      const [summaryLine, status] = await Promise.all([
        getShortDescriptionForRequestAsync(
          request,
          reqid,
          selectedInDevTools,
          true,
          '',
          debuggerPaused,
        ),
        getStatusFromRequestAsync(request, debuggerPaused),
      ]);
      return {
        reqid,
        url: request.url(),
        method: request.method(),
        resourceType: request.resourceType(),
        status,
        pending: isRequestPending(request),
        summaryLine,
      };
    }),
  );

  return {items, pagination: meta};
}

/**
 * Traces exact Set-Cookie response updates oldest-first.
 */
export async function traceSetCookieFlow(
  context: NetworkReadContext,
  cookieName: string,
  options: NetworkFilterOptions = {},
): Promise<SetCookieFlowResult> {
  const filtered = applyNetworkFilters(context.getNetworkRequests(), options);
  const flowEntries = (
    await Promise.all(
      filtered.map(async request => ({
        request,
        setCookieValues: await getSetCookieFlowValues(request, cookieName),
      })),
    )
  ).filter(({setCookieValues}) => setCookieValues.length > 0);

  const {items: pageEntries, meta} = paginateOrThrow(
    flowEntries,
    options.pagination,
  );

  const items: SetCookieFlowItem[] = await Promise.all(
    pageEntries.map(async ({request, setCookieValues}) => {
      const reqid = context.getNetworkRequestStableId(request);
      const requestLine = await getSetCookieFlowRequestLine(
        request,
        reqid,
        reqid === options.networkRequestIdInDevToolsUI,
      );
      return {
        reqid,
        url: request.url(),
        method: request.method(),
        requestLine,
        setCookieValues,
      };
    }),
  );

  return {
    cookieName,
    totalMatches: flowEntries.length,
    items,
    pagination: meta,
  };
}
