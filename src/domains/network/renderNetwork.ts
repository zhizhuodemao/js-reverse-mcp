/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import {renderPaginationInfoLines} from '../../utils/pagination.js';

import type {
  NetworkPaginationMeta,
  NetworkRequestDetailResult,
  NetworkRequestListResult,
  SetCookieFlowResult,
} from './networkQueries.js';

export interface RenderedNetworkOutput<
  Data extends Record<string, unknown> = Record<string, unknown>,
> {
  lines: string[];
  summary: string;
  data: Data;
}

function renderPaginationLines(meta: NetworkPaginationMeta): string[] {
  return renderPaginationInfoLines({
    startIndex: meta.startIndex,
    endIndex: meta.endIndex,
    meta: toStructuredPagination(meta),
  });
}

function toStructuredPagination(meta: NetworkPaginationMeta) {
  return {
    pageIdx: meta.pageIdx,
    pageSize: meta.pageSize,
    totalItems: meta.totalItems,
    totalPages: meta.totalPages,
    hasNextPage: meta.hasNextPage,
    hasPreviousPage: meta.hasPreviousPage,
  };
}

/**
 * Pure renderer for one captured network request detail.
 * Produces text and structuredContent from the same observed snapshot.
 */
export function renderNetworkRequestDetail(detail: NetworkRequestDetailResult) {
  const lines: string[] = [];

  lines.push(`## Request ${detail.url}`);
  lines.push(`Status:  ${detail.status}`);
  lines.push(`### Timing`);
  lines.push(...detail.timingLines);
  lines.push(`### Request Headers`);
  lines.push(...detail.requestHeaderLines);

  if (detail.requestBody) {
    lines.push(`### Request Body`);
    lines.push(detail.requestBody);
  }

  if (detail.responseHeaderLines.length) {
    lines.push(`### Response Headers`);
    lines.push(...detail.responseHeaderLines);
  }

  if (detail.setCookieLines.length) {
    lines.push(`### Set-Cookie`);
    lines.push(...detail.setCookieLines);
  }

  if (detail.pending) {
    lines.push(`### Pending Request`);
    lines.push(
      detail.debuggerPaused
        ? `${detail.status} Resume execution with pause_or_resume(action="resume"), then retry if you need response data.`
        : `${detail.status} Response data is not available yet; retry later after the request completes, or export requestBody/queryParams now.`,
    );
  }

  if (detail.responseBody) {
    lines.push(`### Response Body`);
    lines.push(detail.responseBody);
  }

  if (detail.failureText) {
    lines.push(`### Request failed with`);
    lines.push(detail.failureText);
  }

  if (detail.exportHints.length) {
    lines.push(`### Export hints`);
    for (const hint of detail.exportHints) {
      lines.push(`- ${hint}`);
    }
  }

  if (detail.redirectChainLines.length) {
    lines.push(`### Redirect chain`);
    lines.push(...detail.redirectChainLines);
  }

  return {
    lines,
    summary: `${detail.method} ${detail.url} ${detail.status}`,
    data: {
      request: {
        reqid: detail.reqid,
        url: detail.url,
        method: detail.method,
        resourceType: detail.resourceType,
        status: detail.status,
        pending: detail.pending,
        ...(detail.pending ? {debuggerPaused: detail.debuggerPaused} : {}),
        timing: detail.timingLines,
        requestHeaders: detail.requestHeaderLines,
        ...(detail.requestBody !== undefined
          ? {requestBody: detail.requestBody}
          : {}),
        ...(detail.responseHeaderLines.length
          ? {responseHeaders: detail.responseHeaderLines}
          : {}),
        ...(detail.setCookieLines.length
          ? {setCookie: detail.setCookieLines}
          : {}),
        ...(detail.responseBody !== undefined
          ? {responseBody: detail.responseBody}
          : {}),
        ...(detail.failureText !== undefined
          ? {failureText: detail.failureText}
          : {}),
        ...(detail.exportHints.length ? {exportHints: detail.exportHints} : {}),
        ...(detail.redirectChainLines.length
          ? {redirectChain: detail.redirectChainLines}
          : {}),
      },
    },
  };
}

/**
 * Pure renderer for paginated network request listings.
 */
export function renderNetworkRequestList(result: NetworkRequestListResult) {
  const lines = ['## Network requests'];

  if (result.pagination.totalItems > 0) {
    lines.push(...renderPaginationLines(result.pagination));
    for (const item of result.items) {
      lines.push(item.summaryLine);
    }
  } else {
    lines.push('No requests found.');
  }

  const total = result.pagination.totalItems;
  const reqWord = total === 1 ? 'request' : 'requests';
  const summaryParts = [`${total} ${reqWord}`];
  if (result.pendingCount > 0) {
    summaryParts.push(`${result.pendingCount} pending`);
  }
  if (result.failedCount > 0) {
    summaryParts.push(`${result.failedCount} failed`);
  }

  return {
    lines,
    summary: summaryParts.join(', '),
    data: {
      requests: result.items.map(item => ({
        reqid: item.reqid,
        url: item.url,
        method: item.method,
        resourceType: item.resourceType,
        status: item.status,
        pending: item.pending,
      })),
      pagination: toStructuredPagination(result.pagination),
    },
  };
}

/**
 * Pure renderer for Set-Cookie provenance flows.
 */
export function renderSetCookieFlow(result: SetCookieFlowResult) {
  const lines = [
    `## Set-Cookie flow for ${result.cookieName}`,
    'Matched response Set-Cookie updates, oldest first.',
    'Coverage: current captured network queue only; earlier updates may be missing if capture started late or the FIFO queue rolled over.',
  ];

  if (result.totalMatches > 0) {
    const updateLabel =
      result.totalMatches === 1 ? 'request update' : 'request updates';
    lines.push(`${result.totalMatches} ${updateLabel}`);
    lines.push(...renderPaginationLines(result.pagination));
    for (const item of result.items) {
      lines.push(item.requestLine);
      for (const setCookieValue of item.setCookieValues) {
        lines.push(`set-cookie: ${setCookieValue}`);
      }
    }
  } else {
    lines.push(
      'No Set-Cookie updates found for this cookie in the current captured network queue.',
    );
  }

  return {
    lines,
    summary: `${result.totalMatches} Set-Cookie ${result.totalMatches === 1 ? 'update' : 'updates'} for ${result.cookieName}`,
    data: {
      cookieFlow: result.items.map(item => ({
        reqid: item.reqid,
        url: item.url,
        method: item.method,
        setCookieValues: item.setCookieValues,
      })),
      pagination: toStructuredPagination(result.pagination),
    },
  };
}
