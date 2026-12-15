/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  listNetworkRequestsView,
  readNetworkRequestDetail,
  traceSetCookieFlow,
  type NetworkReadContext,
} from '../../src/domains/network/networkQueries.js';
import {
  renderNetworkRequestDetail,
  renderNetworkRequestList,
  renderSetCookieFlow,
} from '../../src/domains/network/renderNetwork.js';
import type {
  HTTPRequest,
  Response as HTTPResponse,
} from '../../src/third_party/index.js';

function createObservedRequest(opts: {
  url: string;
  method?: string;
  setCookieHeaders?: string[];
  body?: string;
  pending?: boolean;
}) {
  const counts = {
    response: 0,
    requestHeaders: 0,
    responseHeaders: 0,
    body: 0,
  };
  const bodyBuffer = Buffer.from(opts.body ?? 'ok', 'utf8');
  const responseHeaders = [
    {name: 'content-type', value: 'text/plain'},
    ...(opts.setCookieHeaders ?? []).map(value => ({
      name: 'Set-Cookie',
      value,
    })),
  ];

  const response = {
    headers: () => ({'content-type': 'text/plain'}),
    headersArray: async () => {
      counts.responseHeaders++;
      return responseHeaders;
    },
    status: () => 200,
    statusText: () => 'OK',
    body: async () => {
      counts.body++;
      return bodyBuffer;
    },
  } as unknown as HTTPResponse;

  const request = {
    failure: () => null,
    headers: () => ({}),
    headersArray: async () => {
      counts.requestHeaders++;
      return [{name: 'Accept', value: '*/*'}];
    },
    method: () => opts.method ?? 'GET',
    postData: () => null,
    postDataBuffer: () => null,
    redirectedFrom: () => null,
    resourceType: () => 'fetch',
    response: async () => {
      counts.response++;
      if (opts.pending) {
        throw new Error('response() must not be awaited for pending requests');
      }
      return response;
    },
    sizes: async () => ({responseBodySize: bodyBuffer.length}),
    timing: () => ({
      startTime: 0,
      domainLookupStart: -1,
      domainLookupEnd: -1,
      connectStart: -1,
      secureConnectionStart: -1,
      connectEnd: -1,
      requestStart: opts.pending ? -1 : 1,
      responseStart: opts.pending ? -1 : 2,
      responseEnd: opts.pending ? -1 : 3,
    }),
    url: () => opts.url,
  } as unknown as HTTPRequest;

  return {request, counts};
}

test('readNetworkRequestDetail reads request metadata and response at most once', async () => {
  const {request, counts} = createObservedRequest({
    url: 'https://example.test/api',
    body: '{"ok":false,"code":"OUT_OF_STOCK"}',
  });
  let lookups = 0;
  const ctx: NetworkReadContext = {
    getNetworkRequests: () => [request],
    getNetworkRequestById: () => {
      lookups++;
      return request;
    },
    getNetworkRequestStableId: () => 4,
    isDebuggerPaused: () => false,
  };

  const detail = await readNetworkRequestDetail(ctx, 4);
  assert.equal(lookups, 1);
  assert.equal(counts.response, 1);
  assert.equal(counts.requestHeaders, 1);
  assert.equal(counts.responseHeaders, 1);
  assert.equal(counts.body, 1);

  const rendered = renderNetworkRequestDetail(detail);
  assert.match(rendered.lines.join('\n'), /OUT_OF_STOCK/);
  assert.deepEqual(rendered.data, {
    request: {
      reqid: 4,
      url: 'https://example.test/api',
      method: 'GET',
      resourceType: 'fetch',
      status: '[success - 200]',
      pending: false,
    },
  });
});

test('renderNetworkRequestDetail distinguishes running vs paused pending requests purely', () => {
  const base = {
    reqid: 7,
    url: 'https://example.test/slow',
    method: 'GET',
    resourceType: 'fetch',
    pending: true,
    timingLines: ['- Duration: pending'],
    requestHeaderLines: [],
    responseHeaderLines: [],
    setCookieLines: [],
    exportHints: [],
    redirectChainLines: [],
  };

  const running = renderNetworkRequestDetail({
    ...base,
    status: '[pending: waiting for response]',
    debuggerPaused: false,
  });
  assert.match(running.lines.join('\n'), /waiting for response/);
  assert.doesNotMatch(running.lines.join('\n'), /pause_or_resume/);

  const paused = renderNetworkRequestDetail({
    ...base,
    status: '[pending: execution paused; resume before reading response data]',
    debuggerPaused: true,
  });
  assert.match(paused.lines.join('\n'), /pause_or_resume\(action="resume"\)/);
});

test('listNetworkRequestsView shows newest first without mutating storage and skips response bodies', async () => {
  const first = createObservedRequest({url: 'https://example.test/first'});
  const latest = createObservedRequest({url: 'https://example.test/latest'});
  const stored = [first.request, latest.request];
  const ids = new Map<HTTPRequest, number>([
    [first.request, 1],
    [latest.request, 2],
  ]);
  const ctx: NetworkReadContext = {
    getNetworkRequests: () => stored,
    getNetworkRequestById: () => first.request,
    getNetworkRequestStableId: req => ids.get(req) ?? 0,
    isDebuggerPaused: () => false,
  };

  const view = await listNetworkRequestsView(ctx);
  const rendered = renderNetworkRequestList(view);
  const text = rendered.lines.join('\n');
  assert.ok(text.indexOf('/latest') < text.indexOf('/first'));
  assert.deepEqual(stored, [first.request, latest.request]);
  assert.equal(first.counts.body, 0);
  assert.equal(latest.counts.body, 0);
});

test('traceSetCookieFlow paginates oldest-first and rejects out-of-range pages', async () => {
  const first = createObservedRequest({
    url: 'https://example.test/first',
    setCookieHeaders: ['_abck=first; Path=/'],
  });
  const unrelated = createObservedRequest({
    url: 'https://example.test/other',
    setCookieHeaders: ['sid=abc; Path=/'],
  });
  const latest = createObservedRequest({
    url: 'https://example.test/latest',
    setCookieHeaders: ['_abck=latest; Path=/'],
  });
  const ids = new Map<HTTPRequest, number>([
    [first.request, 23],
    [unrelated.request, 24],
    [latest.request, 88],
  ]);
  const ctx: NetworkReadContext = {
    getNetworkRequests: () => [
      first.request,
      unrelated.request,
      latest.request,
    ],
    getNetworkRequestById: () => first.request,
    getNetworkRequestStableId: req => ids.get(req) ?? 0,
    isDebuggerPaused: () => false,
  };

  const flow = await traceSetCookieFlow(ctx, '_abck', {
    pagination: {pageSize: 1},
  });
  const rendered = renderSetCookieFlow(flow);
  const text = rendered.lines.join('\n');
  assert.match(text, /## Set-Cookie flow for _abck/);
  assert.match(text, /Showing 1-1 of 2/);
  assert.match(text, /\[23\] 200 GET https:\/\/example\.test\/first/);
  assert.match(text, /set-cookie: _abck=first/);
  assert.doesNotMatch(text, /sid=abc/);
  assert.doesNotMatch(text, /\/latest/);

  await assert.rejects(
    listNetworkRequestsView(
      {
        ...ctx,
        getNetworkRequests: () => [],
      },
      {pagination: {pageIdx: 1}},
    ),
    /pageIdx 1 is outside/,
  );
});
