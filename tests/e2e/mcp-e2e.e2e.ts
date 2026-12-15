/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {spawn, type ChildProcess} from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type {Socket} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, test} from 'node:test';

import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

interface ToolStructuredResult {
  ok: boolean;
  tool: string;
  summary: string;
  data?: Record<string, unknown>;
  error?: {
    code: string;
    message: string;
    retryable: boolean;
  };
}

interface ParsedToolCall {
  isError: boolean;
  text: string;
  structured: ToolStructuredResult | undefined;
}

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeWsTextFrame(payload: string): Buffer {
  const body = Buffer.from(payload, 'utf8');
  if (body.length < 126) {
    return Buffer.concat([Buffer.from([0x81, body.length]), body]);
  }
  const header = Buffer.alloc(4);
  header[0] = 0x81;
  header[1] = 126;
  header.writeUInt16BE(body.length, 2);
  return Buffer.concat([header, body]);
}

function decodeWsClientTextFrames(chunk: Buffer): string[] {
  const messages: string[] = [];
  let offset = 0;
  while (offset + 2 <= chunk.length) {
    const opcode = chunk[offset] & 0x0f;
    const masked = (chunk[offset + 1] & 0x80) !== 0;
    let payloadLen = chunk[offset + 1] & 0x7f;
    offset += 2;
    if (payloadLen === 126) {
      if (offset + 2 > chunk.length) break;
      payloadLen = chunk.readUInt16BE(offset);
      offset += 2;
    } else if (payloadLen === 127) {
      break;
    }
    const maskKey = masked ? chunk.subarray(offset, offset + 4) : undefined;
    if (masked) offset += 4;
    if (offset + payloadLen > chunk.length) break;
    const raw = Buffer.from(chunk.subarray(offset, offset + payloadLen));
    offset += payloadLen;
    if (maskKey) {
      for (let i = 0; i < raw.length; i++) {
        raw[i] ^= maskKey[i % 4];
      }
    }
    if (opcode === 0x1) {
      messages.push(raw.toString('utf8'));
    }
  }
  return messages;
}

async function resolveChromeBinary(): Promise<string> {
  const candidates = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter((value): value is string => Boolean(value));

  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try next path.
    }
  }
  throw new Error(
    'Chrome binary not found. Set CHROME_BIN to run real-browser E2E tests.',
  );
}

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 5000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  return false;
}

await describe('MCP end-to-end real Chrome contract suite', async () => {
  let server: http.Server;
  let chrome: ChildProcess;
  let client: Client;
  let baseUrl = '';
  let wsUrl = '';
  let userDataDir = '';
  let tmpOutDir = '';

  const fixtureState = {
    ranCount: 0,
    doneCount: 0,
    slowPending: [] as http.ServerResponse[],
    wsSockets: new Set<Socket>(),
  };

  const singleLineBundle = `/*${'x'.repeat(3200)}*/const markerFixture42=123;window.__appGlobal='main-world-ok';window.computeToken=function(seed){const step1=seed+10;const step2=step1*2;return 'tok-'+step2;};setTimeout(()=>{fetch('/ran');fetch('/slow').then(r=>r.text()).then(t=>{if(t==='ok')fetch('/done')});},80);`;
  const exact1000 = `//${'a'.repeat(998)}`;
  const exact1001 = `//${'b'.repeat(999)}`;

  async function callTool(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<ParsedToolCall> {
    const raw = await client.callTool({name, arguments: args});
    const content = Array.isArray(raw.content)
      ? (raw.content as Array<{type: string; text?: string}>)
      : [];
    const text = content
      .map(item =>
        item.type === 'text' ? (item.text ?? '') : `[${item.type}]`,
      )
      .join('\n');
    return {
      isError: Boolean(raw.isError),
      text,
      structured: raw.structuredContent as ToolStructuredResult | undefined,
    };
  }

  before(async () => {
    const chromeBin = await resolveChromeBinary();

    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      switch (url.pathname) {
        case '/a':
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Set-Cookie': [
              'sid=secret-http-only; Path=/; HttpOnly',
              'visible=v1; Path=/',
            ],
          });
          res.end(`<!doctype html><html><head><title>Page A</title></head><body>
            <button id="act-btn" class="dup-btn" onclick="window.__clicked=(window.__clicked||0)+1;document.getElementById('out').textContent='clicked:'+window.__clicked">Run</button>
            <button id="act-btn-2" class="dup-btn">Run 2</button>
            <div id="out">idle</div>
            <iframe name="child-frame" src="/frame"></iframe>
            <script src="/bundle.js"></script>
            <script src="/exact1000.js"></script>
            <script src="/exact1001.js"></script>
          </body></html>`);
          return;
        case '/frame':
          res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
          res.end(
            `<!doctype html><html><body><span id="in-frame">hello-iframe</span></body></html>`,
          );
          return;
        case '/b':
          res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
          res.end(`<!doctype html><html><body><h1>Page B</h1></body></html>`);
          return;
        case '/ws-page':
          res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
          res.end(`<!doctype html><html><body><script>
            const ws = new WebSocket('${wsUrl}');
            ws.addEventListener('open', () => {
              ws.send(JSON.stringify({op: 'ping', seq: 1}));
              ws.send(JSON.stringify({op: 'ping', seq: 2}));
            });
          </script></body></html>`);
          return;
        case '/bundle.js':
          res.writeHead(200, {
            'Content-Type': 'application/javascript; charset=utf-8',
          });
          res.end(singleLineBundle);
          return;
        case '/exact1000.js':
          res.writeHead(200, {
            'Content-Type': 'application/javascript; charset=utf-8',
          });
          res.end(exact1000);
          return;
        case '/exact1001.js':
          res.writeHead(200, {
            'Content-Type': 'application/javascript; charset=utf-8',
          });
          res.end(exact1001);
          return;
        case '/ran':
          fixtureState.ranCount++;
          res.writeHead(200, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({ok: false, code: 'OUT_OF_STOCK'}));
          return;
        case '/done':
          fixtureState.doneCount++;
          res.writeHead(200, {'Content-Type': 'text/plain'});
          res.end('done');
          return;
        case '/slow':
          fixtureState.slowPending.push(res);
          return;
        default:
          res.writeHead(404, {'Content-Type': 'text/plain'});
          res.end('not found');
      }
    });

    server.on('upgrade', (req, socket) => {
      const key = req.headers['sec-websocket-key'];
      if (!key) {
        socket.destroy();
        return;
      }
      const accept = crypto
        .createHash('sha1')
        .update(`${key}${WS_MAGIC}`)
        .digest('base64');
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          '',
          '',
        ].join('\r\n'),
      );
      const netSocket = socket as Socket;
      fixtureState.wsSockets.add(netSocket);
      netSocket.on('data', chunk => {
        for (const msg of decodeWsClientTextFrames(chunk)) {
          netSocket.write(
            encodeWsTextFrame(JSON.stringify({op: 'pong', echo: msg})),
          );
        }
      });
      netSocket.on('close', () => fixtureState.wsSockets.delete(netSocket));
    });

    await new Promise<void>(resolve =>
      server.listen(0, '127.0.0.1', () => resolve()),
    );
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsUrl = `ws://127.0.0.1:${addr.port}/ws`;

    userDataDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'js-rev-e2e-chrome-'),
    );
    tmpOutDir = await fs.mkdtemp(path.join(os.tmpdir(), 'js-rev-e2e-out-'));
    const debugPort = 22000 + Math.floor(Math.random() * 2000);

    chrome = spawn(
      chromeBin,
      [
        `--remote-debugging-port=${debugPort}`,
        `--user-data-dir=${userDataDir}`,
        '--headless=new',
        '--no-first-run',
        '--no-default-browser-check',
        'about:blank',
      ],
      {stdio: 'ignore'},
    );

    let chromeUp = false;
    for (let i = 0; i < 100; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
        if (res.ok) {
          chromeUp = true;
          break;
        }
      } catch {
        // Retry until Chrome listens.
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(chromeUp, true, 'Headless Chrome failed to start');

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        path.resolve('build/src/index.js'),
        `--browserUrl=http://127.0.0.1:${debugPort}`,
      ],
      stderr: 'pipe',
    });
    client = new Client({name: 'js-reverse-e2e', version: '1.0.0'});
    await client.connect(transport);
  });

  after(async () => {
    for (const sock of fixtureState.wsSockets) {
      sock.destroy();
    }
    for (const res of fixtureState.slowPending.splice(0)) {
      res.end();
    }
    await client?.close().catch(() => undefined);
    chrome?.kill('SIGTERM');
    await new Promise<void>(resolve =>
      server ? server.close(() => resolve()) : resolve(),
    );
    if (userDataDir) {
      await fs
        .rm(userDataDir, {recursive: true, force: true})
        .catch(() => undefined);
    }
    if (tmpOutDir) {
      await fs
        .rm(tmpOutDir, {recursive: true, force: true})
        .catch(() => undefined);
    }
  });

  await test('exposes exactly 23 tools without list_console_messages', async () => {
    const listed = await client.listTools();
    assert.equal(listed.tools.length, 23);
    assert.equal(
      listed.tools.some(tool => tool.name === 'list_console_messages'),
      false,
    );
  });

  await test('network: pending slow request, completion, Set-Cookie provenance, export, and reqid=0 validation', async () => {
    const open = await callTool('new_page', {url: `${baseUrl}/a`});
    assert.equal(open.isError, false);

    const arrived = await waitUntil(
      () => fixtureState.ranCount >= 1 && fixtureState.slowPending.length >= 1,
    );
    assert.equal(arrived, true);

    // Pending slow request must NOT claim debugger is paused.
    const slowList = await callTool('list_network_requests', {
      urlFilter: '/slow',
    });
    const slowRequests = slowList.structured?.data?.requests as Array<{
      reqid: number;
      status: string;
      pending: boolean;
    }>;
    assert.equal(slowRequests.length, 1);
    const slowId = slowRequests[0].reqid;
    assert.equal(slowRequests[0].pending, true);
    assert.equal(slowRequests[0].status, '[pending: waiting for response]');

    const slowDetail = await callTool('list_network_requests', {reqid: slowId});
    assert.match(slowDetail.text, /\[pending: waiting for response\]/);
    assert.doesNotMatch(slowDetail.text, /pause_or_resume/);

    const slowExport = await callTool('list_network_requests', {
      reqid: slowId,
      outputFile: path.join(tmpOutDir, 'slow.json'),
      outputPart: 'all',
    });
    assert.equal(slowExport.isError, true);
    assert.equal(slowExport.structured?.error?.code, 'PRECONDITION_FAILED');
    assert.equal(slowExport.structured?.error?.retryable, true);
    assert.doesNotMatch(
      slowExport.structured?.error?.message ?? '',
      /pause_or_resume/,
    );

    // Release slow response and verify completion + body export.
    for (const res of fixtureState.slowPending.splice(0)) {
      res.writeHead(200, {'Content-Type': 'text/plain'});
      res.end('ok');
    }
    assert.equal(await waitUntil(() => fixtureState.doneCount >= 1), true);

    const slowDone = await callTool('list_network_requests', {reqid: slowId});
    assert.equal(
      (slowDone.structured?.data?.request as {pending: boolean; status: string})
        .pending,
      false,
    );
    assert.equal(
      (slowDone.structured?.data?.request as {status: string}).status,
      '[success - 200]',
    );

    const bodyOut = path.join(tmpOutDir, 'slow-body.txt');
    const exported = await callTool('list_network_requests', {
      reqid: slowId,
      outputFile: bodyOut,
      outputPart: 'responseBody',
    });
    assert.equal(exported.isError, false);
    assert.equal(await fs.readFile(bodyOut, 'utf8'), 'ok');

    // HttpOnly Set-Cookie provenance works on /a document response.
    const cookieFlow = await callTool('list_network_requests', {
      cookieName: 'sid',
    });
    const flowEntries = cookieFlow.structured?.data?.cookieFlow as Array<{
      url: string;
      setCookieValues: string[];
    }>;
    assert.equal(flowEntries.length, 1);
    assert.ok(flowEntries[0].url.endsWith('/a'));
    assert.match(flowEntries[0].setCookieValues[0], /sid=secret-http-only/);

    // Invalid reqid=0 is rejected rather than returning empty success.
    const req0 = await callTool('list_network_requests', {reqid: 0});
    assert.equal(req0.isError, true);
  });

  await test('sources: search_in_sources, get_script_source 1000/1001 boundary, offset read, and save_script_source', async () => {
    const search = await callTool('search_in_sources', {
      query: 'markerFixture42',
      urlFilter: 'bundle.js',
    });
    assert.equal(search.isError, false);
    const matches = search.structured?.data?.matches as Array<{
      url: string;
      lineNumber: number;
      lineContent: string;
    }>;
    assert.equal(matches.length, 1);
    assert.match(matches[0].lineContent, /markerFixture42=123/);

    const read1000 = await callTool('get_script_source', {
      url: `${baseUrl}/exact1000.js`,
      startLine: 1,
      endLine: 1,
    });
    assert.equal(read1000.isError, false);
    assert.equal((read1000.structured?.data?.source as string).length, 1000);

    const read1001 = await callTool('get_script_source', {
      url: `${baseUrl}/exact1001.js`,
      startLine: 1,
      endLine: 1,
    });
    assert.equal(read1001.isError, false);
    assert.equal(read1001.structured?.data?.truncated, true);
    assert.equal(read1001.structured?.data?.totalChars, 1001);
    assert.equal(read1001.structured?.data?.lineOffset, 0);

    const offsetRead = await callTool('get_script_source', {
      url: `${baseUrl}/bundle.js`,
      offset: 0,
      length: 4000,
    });
    assert.match(
      offsetRead.structured?.data?.source as string,
      /markerFixture42=123/,
    );

    // Invalid bounds rejected.
    assert.equal(
      (
        await callTool('get_script_source', {
          url: `${baseUrl}/exact1000.js`,
          startLine: 0,
        })
      ).isError,
      true,
    );
    assert.equal(
      (
        await callTool('get_script_source', {
          url: `${baseUrl}/exact1000.js`,
          offset: 20,
          length: -5,
        })
      ).isError,
      true,
    );

    // Save formatted bundle and verify overwrite protection.
    const savedFile = path.join(tmpOutDir, 'bundle-formatted.js');
    const saved = await callTool('save_script_source', {
      url: `${baseUrl}/bundle.js`,
      filePath: savedFile,
    });
    assert.equal(saved.isError, false);
    assert.equal(saved.structured?.data?.formatted, true);
    const savedText = await fs.readFile(savedFile, 'utf8');
    assert.ok(savedText.split('\n').length > 3);

    const overwriteBlocked = await callTool('save_script_source', {
      url: `${baseUrl}/bundle.js`,
      filePath: savedFile,
    });
    assert.equal(overwriteBlocked.isError, true);
    assert.equal(
      overwriteBlocked.structured?.error?.code,
      'CONFIRMATION_REQUIRED',
    );
  });

  await test('debugger & evaluate: breakpoint hit, paused inspection, paused eval, step, resume, and cleanup', async () => {
    const bp = await callTool('set_breakpoint_on_text', {
      text: 'const step2=step1*2;',
      urlFilter: 'bundle.js',
    });
    assert.equal(bp.isError, false);

    // Schedule computeToken asynchronously so evaluate_script returns cleanly while debugger pauses.
    const trigger = await callTool('evaluate_script', {
      confirm: true,
      mainWorld: true,
      function:
        '() => { setTimeout(() => { window.__tokenResult = window.computeToken(5); }, 30); return window.__appGlobal; }',
    });
    assert.equal(trigger.isError, false);
    assert.match(trigger.text, /main-world-ok/);

    // Wait for debugger to pause.
    let paused = await callTool('get_paused_info', {includeScopes: true});
    for (let i = 0; i < 30 && paused.isError; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      paused = await callTool('get_paused_info', {includeScopes: true});
    }
    assert.equal(paused.isError, false);
    assert.equal(paused.structured?.data?.paused, true);
    assert.match(paused.text, /step1: 15/);

    const pausedEval = await callTool('evaluate_script', {
      confirm: true,
      frameIndex: 0,
      function: '() => step1 + 100',
    });
    assert.equal(pausedEval.isError, false);
    assert.match(pausedEval.text, /115/);

    const stepped = await callTool('step', {direction: 'over'});
    assert.equal(stepped.isError, false);

    const resumed = await callTool('pause_or_resume', {action: 'resume'});
    assert.equal(resumed.isError, false);

    const removed = await callTool('remove_breakpoint', {
      action: 'remove_all',
      confirm: true,
    });
    assert.equal(removed.isError, false);

    const finalVal = await callTool('evaluate_script', {
      confirm: true,
      mainWorld: true,
      function: '() => window.__tokenResult',
    });
    assert.match(finalVal.text, /tok-30/);
  });

  await test('pages, frames, click_element, screenshot, and clear_site_data', async () => {
    // Click requires confirmation and refuses to guess among multiple matches.
    const unconfirmed = await callTool('click_element', {
      selector: '#act-btn',
    });
    assert.equal(unconfirmed.isError, true);
    assert.equal(unconfirmed.structured?.error?.code, 'CONFIRMATION_REQUIRED');

    const ambiguous = await callTool('click_element', {
      selector: '.dup-btn',
      confirm: true,
    });
    assert.equal(ambiguous.isError, true);
    assert.equal(ambiguous.structured?.error?.code, 'CONFLICT');

    const clicked = await callTool('click_element', {
      selector: '#act-btn',
      confirm: true,
    });
    assert.equal(clicked.isError, false);

    const outText = await callTool('evaluate_script', {
      confirm: true,
      function: '() => document.getElementById("out")?.textContent',
    });
    assert.match(outText.text, /clicked:1/);

    // Frame listing and switching.
    const frames = await callTool('select_frame', {});
    const frameList = frames.structured?.data?.frames as Array<{
      frameIdx: number;
      name: string;
    }>;
    const child = frameList.find(f => f.name === 'child-frame');
    assert.ok(child);

    const switched = await callTool('select_frame', {frameIdx: child.frameIdx});
    assert.equal(switched.isError, false);
    const inFrame = await callTool('evaluate_script', {
      confirm: true,
      function: '() => document.getElementById("in-frame")?.textContent',
    });
    assert.match(inFrame.text, /hello-iframe/);
    const backToMain = await callTool('select_frame', {frameIdx: 0});
    assert.equal(backToMain.isError, false);

    // Clear site data removes visible cookie.
    const cleared = await callTool('clear_site_data', {confirm: true});
    assert.equal(cleared.isError, false);
    const cookieAfter = await callTool('evaluate_script', {
      confirm: true,
      function: '() => document.cookie',
    });
    assert.doesNotMatch(cookieAfter.text, /visible=v1/);

    // Cross-page scoping: open page B then switch back to A.
    const pageB = await callTool('new_page', {url: `${baseUrl}/b`});
    assert.equal(pageB.isError, false);
    const pages = pageB.structured?.data?.pages as Array<{
      pageIdx: number;
      url: string;
    }>;
    const pageAIdx = pages.find(p => p.url.endsWith('/a'))?.pageIdx;
    assert.notEqual(pageAIdx, undefined);
    await callTool('select_page', {pageIdx: pageAIdx});
  });

  await test('websocket: lazy capture, frame listing, pattern analysis, and frame detail', async () => {
    // Initialize lazy WebSocket capability first, then open WS page.
    const initWs = await callTool('get_websocket_messages', {});
    assert.equal(initWs.isError, false);

    await callTool('new_page', {url: `${baseUrl}/ws-page`});

    let connections: Array<{wsid: number; frameCount: number}> = [];
    for (let i = 0; i < 40; i++) {
      const listed = await callTool('get_websocket_messages', {});
      connections =
        (listed.structured?.data?.connections as Array<{
          wsid: number;
          frameCount: number;
        }>) ?? [];
      if (connections.length > 0 && connections[0].frameCount >= 4) {
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(connections.length >= 1);
    assert.ok(connections[0].frameCount >= 4);

    const wsid = connections[0].wsid;
    const analyzed = await callTool('get_websocket_messages', {
      wsid,
      analyze: true,
    });
    assert.equal(analyzed.isError, false);
    assert.ok(
      ((analyzed.structured?.data?.groups as unknown[])?.length ?? 0) >= 1,
    );

    const frame0 = await callTool('get_websocket_messages', {
      wsid,
      frameIndex: 0,
    });
    assert.equal(frame0.isError, false);
    assert.match(
      (frame0.structured?.data?.frame as {payloadData: string}).payloadData,
      /ping/,
    );
  });
});
