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

import {ALL_TOOLS} from '../../src/tools/registry.js';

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

function handleWsClientFrames(socket: Socket, chunk: Buffer): void {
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
    if (opcode === 0x8) {
      // Complete the closing handshake so Chrome can report webSocketClosed.
      socket.end(Buffer.from([0x88, 0]));
      return;
    }
    if (opcode === 0x1) {
      socket.write(
        encodeWsTextFrame(
          JSON.stringify({op: 'pong', echo: raw.toString('utf8')}),
        ),
      );
    }
  }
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
    blockedHits: 0,
    slowPending: [] as http.ServerResponse[],
    wsSockets: new Set<Socket>(),
  };

  const singleLineBundle = `/*${'x'.repeat(3200)}*/const markerFixture42=123;window.__appGlobal='main-world-ok';window.computeToken=function(seed){const step1=seed+10;const step2=step1*2;return 'tok-'+step2;};setTimeout(()=>{fetch('/ran');fetch('/slow').then(r=>r.text()).then(t=>{if(t==='ok')fetch('/done')});},80);`;
  const exact4000 = `//${'a'.repeat(3998)}`;
  const exact4001 = `//${'b'.repeat(3999)}`;

  const registeredNames = ALL_TOOLS.map(tool => tool.name).sort();

  async function waitForPaused(includeScopes = false) {
    for (let i = 0; i < 40; i++) {
      const info = await callTool('get_paused_info', {includeScopes});
      assert.equal(info.isError, false, info.text);
      if (info.structured?.data?.paused === true) return info;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw new Error('Expected debugger to pause');
  }

  async function callTool(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<ParsedToolCall> {
    assert.ok(registeredNames.includes(name), `Unregistered MCP tool: ${name}`);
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
            <input id="search-input" type="text" value="init" oninput="window.__inputLog=(window.__inputLog||[]);window.__inputLog.push({v:this.value,trusted:event.isTrusted})" onkeydown="window.__keyLog=(window.__keyLog||[]);window.__keyLog.push({k:event.key,trusted:event.isTrusted})">
            <div id="out">idle</div>
            <iframe name="child-frame" src="/frame"></iframe>
            <script src="/bundle.js"></script>
            <script src="/exact4000.js"></script>
            <script src="/exact4001.js"></script>
          </body></html>`);
          return;
        case '/frame':
          res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
          res.end(
            `<!doctype html><html><body><span id="in-frame">hello-iframe</span></body></html>`,
          );
          return;
        case '/twin':
          res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
          res.end(
            `<!doctype html><html><body><div id="twin-root"></div><script>
              if (window === window.top) {
                const topEl = document.createElement('div');
                topEl.id = 'topOnly';
                topEl.textContent = 'top';
                document.body.appendChild(topEl);
                const ifr = document.createElement('iframe');
                ifr.src = '/twin';
                document.body.appendChild(ifr);
              } else {
                const kidEl = document.createElement('div');
                kidEl.id = 'kidOnly';
                kidEl.textContent = 'kid';
                document.body.appendChild(kidEl);
              }
            </script></body></html>`,
          );
          return;
        case '/oopif-host': {
          const port = (server.address() as {port: number}).port;
          res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
          res.end(
            `<!doctype html><html><body><script src="/host-only.js"></script><iframe name="xsite" src="http://localhost:${port}/oopif"></iframe></body></html>`,
          );
          return;
        }
        case '/host-only.js':
          res.writeHead(200, {
            'Content-Type': 'application/javascript; charset=utf-8',
          });
          res.end('window.__hostOnlyScript = 1;');
          return;
        case '/oopif':
          res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
          res.end(
            `<!doctype html><html><body><div id="oopif-tag">cross-site-frame</div><script src="/oopif.js"></script></body></html>`,
          );
          return;
        case '/oopif.js':
          res.writeHead(200, {
            'Content-Type': 'application/javascript; charset=utf-8',
          });
          res.end('window.__oopifScript = 42;');
          return;
        case '/closed-shadow-host':
          res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
          res.end(
            `<!doctype html><html><body><iframe name="shadow-kid" src="/closed-shadow-frame"></iframe></body></html>`,
          );
          return;
        case '/closed-shadow-frame':
          res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
          res.end(`<!doctype html><html><body><script>
            const host = document.createElement('div');
            host.style.cssText = 'width:130px;height:24px;';
            document.body.appendChild(host);
            const sr = host.attachShadow({mode: 'closed'});
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.style.cssText = 'display:block;width:130px;height:24px;opacity:0;';
            sr.appendChild(cb);
            window.__frameClosedClick = null;
            cb.addEventListener('click', e => {
              window.__frameClosedClick = {isTrusted: e.isTrusted, checked: cb.checked};
            });
          </script></body></html>`);
          return;
        case '/instant-nav':
          res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
          res.end(`<!doctype html><html><body>
            <form id="f" method="POST" action="/instant-nav-after"><input name="ok" value="1"></form>
            <script>
              window.__triggerInstantNav = () => fetch('/instant-nav-body')
                .then(r => r.text())
                .then(() => { document.getElementById('f').submit(); });
            </script>
          </body></html>`);
          return;
        case '/instant-nav-body': {
          const payload = 'INSTANT_NAV_BODY_' + 'Z'.repeat(4096);
          res.writeHead(200, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Content-Length': String(Buffer.byteLength(payload)),
          });
          res.end(payload);
          return;
        }
        case '/instant-nav-after':
          res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
          res.end('<!doctype html><html><body>NAV_COMPLETE</body></html>');
          return;
        case '/b':
          res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
          res.end(
            `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><h1>Page B</h1><div id="ref">${req.headers.referer ?? ''}</div><div id="ua">${req.headers['user-agent'] ?? ''}</div></body></html>`,
          );
          return;
        case '/blocked-script.js':
          fixtureState.blockedHits++;
          res.writeHead(200, {
            'Content-Type': 'application/javascript; charset=utf-8',
          });
          res.end('window.__blockedLoaded = true;');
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
        case '/exact4000.js':
          res.writeHead(200, {
            'Content-Type': 'application/javascript; charset=utf-8',
          });
          res.end(exact4000);
          return;
        case '/exact4001.js':
          res.writeHead(200, {
            'Content-Type': 'application/javascript; charset=utf-8',
          });
          res.end(exact4001);
          return;
        case '/inline-bp':
          res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
          res.end(
            [
              '<!doctype html>',
              '<html>',
              '<body>',
              '<script>',
              'function runInlineTarget() {',
              '  let step = 1, __local = null;',
              '  step = 2;',
              '  step = 3;',
              '  window.targetMark = step;',
              '  return step;',
              '}',
              '</script>',
              '</body>',
              '</html>',
            ].join('\n'),
          );
          return;
        case '/coord-matrix':
          res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
          res.end(
            [
              '<!doctype html>',
              '<html><body>',
              '<script>',
              'window.plainMulti = function() {',
              '  window.__m = [null, null, null];',
              '  window.__m[0] = 1;',
              '  window.__m[1] = 2; // markPlainMulti',
              '  window.__m[2] = 3;',
              '};',
              '</script>',
              '    <script>window.plainSingle = function() { window.__m = [null, null, null]; window.__m[0] = 1; window.__m[1] = 2; /* markPlainSingle */ window.__m[2] = 3; };</script>',
              '<script>',
              'window.namedMulti = function() {',
              '  window.__m = [null, null, null];',
              '  window.__m[0] = 1;',
              '  window.__m[1] = 2; // markNamedMulti',
              '  window.__m[2] = 3;',
              '};',
              '//# sourceURL=fixture-named-multi.js',
              '</script>',
              '    <script>window.namedSingle = function() { window.__m = [null, null, null]; window.__m[0] = 1; window.__m[1] = 2; /* markNamedSingle */ window.__m[2] = 3; }; //# sourceURL=fixture-named-single.js</script>',
              '<script src="/lt-lf.js"></script>',
              '<script src="/lt-crlf.js"></script>',
              '<script src="/lt-cr.js"></script>',
              '<script src="/lt-ls.js"></script>',
              '<script src="/lt-ps.js"></script>',
              '</body></html>',
            ].join('\n'),
          );
          return;
        case '/lt-lf.js':
        case '/lt-crlf.js':
        case '/lt-cr.js':
        case '/lt-ls.js':
        case '/lt-ps.js': {
          const map: Record<string, [string, string]> = {
            '/lt-lf.js': ['\n', 'LF'],
            '/lt-crlf.js': ['\r\n', 'CRLF'],
            '/lt-cr.js': ['\r', 'CR'],
            '/lt-ls.js': ['\u2028', 'LS'],
            '/lt-ps.js': ['\u2029', 'PS'],
          };
          const [sep, tag] = map[url.pathname];
          res.writeHead(200, {
            'Content-Type': 'application/javascript; charset=utf-8',
          });
          res.end(
            [
              `window.runLT_${tag} = function() {`,
              '  window.__m = [null, null, null]; window.__m[0] = 1;',
              `  window.__m[1] = 2; // markLT_${tag}`,
              '  window.__m[2] = 3;',
              '};',
            ].join(sep),
          );
          return;
        }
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
      netSocket.on('data', chunk => handleWsClientFrames(netSocket, chunk));
      netSocket.on('close', () => fixtureState.wsSockets.delete(netSocket));
    });

    await new Promise<void>(resolve => server.listen(0, () => resolve()));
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
    for (let i = 0; i < 250; i++) {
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
        path.resolve(process.env.MCP_E2E_ENTRY ?? 'build/src/index.js'),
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

  await test('tools/list matches the registry and exposes strict input schemas', async () => {
    const manifest = JSON.parse(await fs.readFile('package.json', 'utf8')) as {
      version: string;
    };
    assert.equal(client.getServerVersion()?.version, manifest.version);
    const listed = await client.listTools();
    assert.deepEqual(listed.tools.map(t => t.name).sort(), registeredNames);
    for (const tool of listed.tools) {
      assert.equal(
        tool.inputSchema.additionalProperties,
        false,
        `Expected strict additionalProperties=false for ${tool.name}`,
      );
    }
  });

  await test('network: pending slow request, completion, Set-Cookie provenance and export', async () => {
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

    const slowDetail = await callTool('get_network_request', {reqid: slowId});
    assert.match(slowDetail.text, /\[pending: waiting for response\]/);
    assert.doesNotMatch(slowDetail.text, /pause_or_resume/);

    const slowExport = await callTool('save_network_request', {
      reqid: slowId,
      filePath: path.join(tmpOutDir, 'slow.json'),
      part: 'all',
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

    const slowDone = await callTool('get_network_request', {reqid: slowId});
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
    const exported = await callTool('save_network_request', {
      reqid: slowId,
      filePath: bodyOut,
      part: 'responseBody',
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

    // list_cookies exposes HttpOnly cookie that document.cookie cannot read.
    const allCookies = await callTool('list_cookies', {});
    assert.equal(allCookies.isError, false);
    const sidOnly = await callTool('list_cookies', {name: 'sid'});
    const sidEntries = sidOnly.structured?.data?.cookies as Array<{
      name: string;
      value: string;
      httpOnly: boolean;
    }>;
    assert.equal(sidEntries.length, 1);
    assert.equal(sidEntries[0].value, 'secret-http-only');
    assert.equal(sidEntries[0].httpOnly, true);

    // get_request_initiator accepts unified reqid parameter.
    const ranList = await callTool('list_network_requests', {
      urlFilter: '/ran',
    });
    const ranId = (
      ranList.structured?.data?.requests as Array<{reqid: number}>
    )[0].reqid;
    const initiator = await callTool('get_request_initiator', {reqid: ranId});
    assert.equal(initiator.isError, false);
    assert.equal(initiator.structured?.data?.reqid, ranId);
  });

  await test('target state: cross-origin OOPIF lazy debugger attachment and post-navigation frame reset', async () => {
    // Runs BEFORE any debugger tool so Debugger is still lazily uninitialized.
    await callTool('navigate_page', {url: `${baseUrl}/oopif-host`});

    let xsiteIdx: number | undefined;
    for (let i = 0; i < 40; i++) {
      const listed = await callTool('list_frames', {});
      const frames = listed.structured?.data?.frames as Array<{
        frameIdx: number;
        url: string;
        name: string;
      }>;
      const match = frames.find(
        f => f.name === 'xsite' && f.url.includes('/oopif'),
      );
      if (match) {
        xsiteIdx = match.frameIdx;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.notEqual(xsiteIdx, undefined);

    const selected = await callTool('select_frame', {frameIdx: xsiteIdx});
    assert.equal(selected.isError, false);

    // list_pages must surface selectedFrame in BOTH text and structuredContent.
    const pagesWithFrame = await callTool('list_pages', {});
    assert.equal(pagesWithFrame.isError, false);
    assert.match(pagesWithFrame.text, /## Selected Frame/);
    const selectedFrameData = pagesWithFrame.structured?.data?.selectedFrame as
      | {url: string; name: string}
      | undefined;
    assert.ok(selectedFrameData);
    assert.equal(selectedFrameData.name, 'xsite');
    assert.match(selectedFrameData.url, /\/oopif$/);

    // First list_scripts call after lazy select_frame must inspect the OOPIF,
    // NOT the main page.
    const scripts = await callTool('list_scripts', {});
    assert.equal(scripts.isError, false);
    const scriptUrls = (
      scripts.structured?.data?.scripts as Array<{url: string | null}>
    )
      .map(s => s.url)
      .filter((u): u is string => typeof u === 'string');
    assert.ok(
      scriptUrls.some(u => u.endsWith('/oopif.js')),
      `Expected /oopif.js on first list_scripts, got: ${JSON.stringify(scriptUrls)}`,
    );
    assert.equal(
      scriptUrls.some(u => u.endsWith('/host-only.js')),
      false,
    );

    // Navigating the page while a child frame is selected must reset frame
    // selection cleanly (no "Frame was detached") and re-attach debugger to
    // the main page.
    const navToA = await callTool('navigate_page', {url: `${baseUrl}/a`});
    assert.equal(navToA.isError, false);
    assert.equal(navToA.structured?.data?.navigationStatus, 'completed');
    assert.equal(navToA.structured?.data?.paused, false);
    assert.equal(navToA.structured?.data?.selectedFrame, undefined);

    const evalAfterNav = await callTool('evaluate_script', {
      function: '() => document.getElementById("out")?.textContent',
    });
    assert.equal(evalAfterNav.isError, false);
    assert.match(evalAfterNav.text, /idle/);

    const mainScripts = await callTool('list_scripts', {});
    assert.equal(mainScripts.isError, false);
    const mainUrls = (
      mainScripts.structured?.data?.scripts as Array<{url: string | null}>
    )
      .map(s => s.url)
      .filter((u): u is string => typeof u === 'string');
    assert.ok(
      mainUrls.some(u => u.endsWith('/bundle.js')),
      `Expected /bundle.js after navigating off OOPIF, got: ${JSON.stringify(mainUrls)}`,
    );
  });

  await test('sources: search_in_sources, get_script_source 4000/4001 boundary, offset read, and save_script_source', async () => {
    // search_in_sources rejects invalid regex and centers regex preview
    // around actual match on minified /bundle.js.
    const badRegex = await callTool('search_in_sources', {
      query: '[unclosed',
      isRegex: true,
    });
    assert.equal(badRegex.isError, true);
    assert.equal(badRegex.structured?.error?.code, 'INVALID_ARGUMENT');

    const regexSearch = await callTool('search_in_sources', {
      query: 'markerFixture\\d+',
      isRegex: true,
      urlFilter: 'bundle.js',
      maxLineLength: 80,
    });
    assert.equal(regexSearch.isError, false);
    assert.ok((regexSearch.structured?.data?.searchedScripts as number) >= 1);
    assert.equal(regexSearch.structured?.data?.failedScripts, 0);
    const regexMatches = regexSearch.structured?.data?.matches as Array<{
      scriptId: string;
      lineNumber: number;
      columnNumber?: number;
      offset?: number;
      lineContent: string;
    }>;
    assert.equal(regexMatches.length, 1);
    assert.match(regexMatches[0].lineContent, /markerFixture42/);
    assert.equal(typeof regexMatches[0].columnNumber, 'number');
    assert.equal(typeof regexMatches[0].offset, 'number');
    // Feed returned offset directly into get_script_source to verify exact coordinate alignment.
    const slicedSource = await callTool('get_script_source', {
      scriptId: regexMatches[0].scriptId,
      offset: regexMatches[0].offset,
      length: 40,
    });
    assert.equal(slicedSource.isError, false, slicedSource.text);
    assert.ok(
      String(slicedSource.structured?.data?.source).startsWith(
        'markerFixture42',
      ),
      `Expected offset slice to start with markerFixture42, got: ${slicedSource.structured?.data?.source}`,
    );

    const read4000 = await callTool('get_script_source', {
      url: `${baseUrl}/exact4000.js`,
      startLine: 1,
      endLine: 1,
    });
    assert.equal(read4000.isError, false);
    assert.equal((read4000.structured?.data?.source as string).length, 4000);

    const read4001 = await callTool('get_script_source', {
      url: `${baseUrl}/exact4001.js`,
      startLine: 1,
      endLine: 1,
    });
    assert.equal(read4001.isError, false);
    assert.equal(read4001.structured?.data?.truncated, true);
    assert.equal(read4001.structured?.data?.totalChars, 4001);
    assert.equal(read4001.structured?.data?.lineOffset, 0);

    // A zero-width regex match at EOF is a valid read offset.
    const eofSearch = await callTool('search_in_sources', {
      query: '$',
      isRegex: true,
      urlFilter: 'exact4000.js',
    });
    assert.equal(eofSearch.isError, false, eofSearch.text);
    const [eofMatch] = eofSearch.structured?.data?.matches as Array<{
      scriptId: string;
      offset?: number;
    }>;
    assert.equal(eofMatch.offset, 4000);
    const eofRead = await callTool('get_script_source', {
      scriptId: eofMatch.scriptId,
      offset: eofMatch.offset,
    });
    assert.equal(eofRead.isError, false, eofRead.text);
    assert.equal(eofRead.structured?.data?.startOffset, 4000);
    assert.equal(eofRead.structured?.data?.endOffset, 4000);
    assert.equal(eofRead.structured?.data?.source, '');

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
    const bp = await callTool('set_breakpoint', {
      text: 'const step2=step1*2;',
      urlFilter: 'bundle.js',
    });
    assert.equal(bp.isError, false);

    // Before breakpoint hits, get_paused_info returns paused=false cleanly.
    const notPaused = await callTool('get_paused_info', {includeScopes: false});
    assert.equal(notPaused.isError, false);
    assert.equal(notPaused.structured?.data?.paused, false);

    // Schedule computeToken asynchronously so evaluate_script returns cleanly while debugger pauses.
    const trigger = await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { setTimeout(() => { window.__tokenResult = window.computeToken(5); }, 30); return window.__appGlobal; }',
    });
    assert.equal(trigger.isError, false);
    assert.match(trigger.text, /main-world-ok/);

    const paused = await waitForPaused(true);
    assert.match(paused.text, /step1: 15/);
    const [top] = paused.structured?.data?.callFrames as Array<{url: string}>;
    assert.equal(top.url, `${baseUrl}/bundle.js`);
    assert.ok(Array.isArray(paused.structured?.data?.scopes));

    const pausedEval = await callTool('evaluate_script', {
      frameIndex: 0,
      function: '() => step1 + 100',
    });
    assert.equal(pausedEval.isError, false);
    assert.match(pausedEval.text, /115/);

    const stepped = await callTool('step', {direction: 'over'});
    assert.equal(stepped.isError, false);
    assert.equal(
      (stepped.structured?.data?.callFrame as {url: string}).url,
      top.url,
    );
    assert.match(stepped.text, /bundle\.js:/);

    const resumed = await callTool('pause_or_resume', {action: 'resume'});
    assert.equal(resumed.isError, false);

    const removed = await callTool('remove_breakpoint', {
      action: 'remove_all',
    });
    assert.equal(removed.isError, false);

    const finalVal = await callTool('evaluate_script', {
      mainWorld: true,
      function: '() => window.__tokenResult',
    });
    assert.match(finalVal.text, /tok-30/);

    // Inline/eval breakpoint via scriptId coordinates (restorable=false).
    const evalDef = await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { window.__evalAdd = new Function("x", ["const eval" + "Step = x + 7;", "ret" + "urn eval" + "Step * 3;"].join("\\n")); return typeof window.__evalAdd; }',
    });
    assert.equal(evalDef.isError, false);
    const evalMatch = await callTool('search_in_sources', {
      query: 'return evalStep * 3;',
    });
    const evalMatches = evalMatch.structured?.data?.matches as Array<{
      scriptId: string;
      lineNumber: number;
    }>;
    assert.equal(evalMatches.length, 1);
    const evalScriptId = evalMatches[0].scriptId;

    const evalBp = await callTool('set_breakpoint', {
      scriptId: evalScriptId,
      lineNumber: evalMatches[0].lineNumber,
      columnNumber: 0,
    });
    assert.equal(evalBp.isError, false);
    assert.equal(evalBp.structured?.data?.restorable, false);

    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { setTimeout(() => { window.__evalOut = window.__evalAdd(4); }, 30); return "scheduled"; }',
    });
    const evalPaused = await waitForPaused(true);
    assert.match(evalPaused.text, /evalStep: 11/);
    await callTool('pause_or_resume', {action: 'resume'});
    await callTool('remove_breakpoint', {action: 'remove_all'});
    const evalOut = await callTool('evaluate_script', {
      mainWorld: true,
      function: '() => window.__evalOut',
    });
    assert.match(evalOut.text, /33/);
  });

  await test('init scripts, explicit referer, and strict parameter constraints', async () => {
    // Register pre-load init script, reload, verify execution before page scripts, then remove.
    const added = await callTool('add_init_script', {
      name: 'pre-hook',
      source: 'window.__preLoadHook = "injected-before-dom";',
    });
    assert.equal(added.isError, false);
    const scriptId = added.structured?.data?.id as string;
    assert.ok(scriptId);

    const listedInit = await callTool('list_init_scripts', {});
    assert.equal((listedInit.structured?.data?.scripts as unknown[]).length, 1);

    const reloaded = await callTool('navigate_page', {type: 'reload'});
    assert.equal(reloaded.isError, false);
    const hookVal = await callTool('evaluate_script', {
      mainWorld: true,
      function: '() => window.__preLoadHook',
    });
    assert.match(hookVal.text, /injected-before-dom/);

    const removedInit = await callTool('remove_init_script', {id: scriptId});
    assert.equal(removedInit.isError, false);
    assert.equal(removedInit.structured?.data?.remainingCount, 0);

    await callTool('navigate_page', {type: 'reload'});
    const hookAfterRemove = await callTool('evaluate_script', {
      mainWorld: true,
      function: '() => typeof window.__preLoadHook',
    });
    assert.match(hookAfterRemove.text, /undefined/);

    // Explicit referer: omitted sends no hidden Google referer; explicit value is sent.
    await callTool('navigate_page', {url: `${baseUrl}/b`});
    const noRef = await callTool('evaluate_script', {
      function: '() => document.getElementById("ref")?.textContent',
    });
    assert.doesNotMatch(noRef.text, /google\.com/);

    await callTool('navigate_page', {
      url: `${baseUrl}/b`,
      referer: 'https://custom.example/from',
    });
    const customRef = await callTool('evaluate_script', {
      function: '() => document.getElementById("ref")?.textContent',
    });
    assert.match(customRef.text, /https:\/\/custom\.example\/from/);

    // Restore /a for subsequent page/frame/cookie tests.
    await callTool('navigate_page', {url: `${baseUrl}/a`});

    // Verify strict input validation at the MCP boundary.
    const typoList = await callTool('list_network_requests', {
      urlFIlter: 'novalue',
    });
    assert.equal(typoList.isError, true);
    assert.match(typoList.text, /unrecognized|urlFIlter/i);

    // Strict parameter constraints reject invalid/conflicting combinations.
    assert.equal(
      (
        await callTool('evaluate_script', {
          frameIndex: 0,
          function: '() => 1',
        })
      ).structured?.error?.code,
      'PRECONDITION_FAILED',
    );
    assert.equal(
      (
        await callTool('navigate_page', {
          type: 'reload',
          url: `${baseUrl}/a`,
        })
      ).structured?.error?.code,
      'INVALID_ARGUMENT',
    );
    assert.equal(
      (
        await callTool('take_screenshot', {
          format: 'png',
          quality: 80,
        })
      ).structured?.error?.code,
      'INVALID_ARGUMENT',
    );
    assert.equal(
      (
        await callTool('get_paused_info', {
          includeScopes: false,
          frameIndex: 0,
        })
      ).structured?.error?.code,
      'INVALID_ARGUMENT',
    );
  });

  await test('pages, frames, click_element, screenshot, and clear_site_data', async () => {
    // Click refuses to guess among multiple matches.
    const ambiguous = await callTool('click_element', {
      selector: '.dup-btn',
    });
    assert.equal(ambiguous.isError, true);
    assert.equal(ambiguous.structured?.error?.code, 'CONFLICT');

    const clicked = await callTool('click_element', {
      selector: '#act-btn',
    });
    assert.equal(clicked.isError, false);

    const outText = await callTool('evaluate_script', {
      function: '() => document.getElementById("out")?.textContent',
    });
    assert.match(outText.text, /clicked:1/);

    // Real CDP fill_element (replace + append) and press_key (with/without selector) with isTrusted=true.
    const filled = await callTool('fill_element', {
      selector: '#search-input',
      value: 'hello',
    });
    assert.equal(filled.isError, false);
    assert.equal(filled.structured?.data?.charLength, 5);
    assert.equal(filled.structured?.data?.cleared, true);

    const appended = await callTool('fill_element', {
      selector: '#search-input',
      value: '-world',
      clear: false,
    });
    assert.equal(appended.isError, false);
    assert.equal(appended.structured?.data?.cleared, false);

    const enterPressed = await callTool('press_key', {
      selector: '#search-input',
      key: 'Enter',
    });
    assert.equal(enterPressed.isError, false);

    const escPressed = await callTool('press_key', {key: 'Escape'});
    assert.equal(escPressed.isError, false);

    assert.equal(
      (await callTool('press_key', {key: 'Enter', index: 0})).structured?.error
        ?.code,
      'INVALID_ARGUMENT',
    );

    const inputVerify = await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => ({ val: document.getElementById("search-input").value, inputTrusted: (window.__inputLog||[]).every(e => e.trusted) && (window.__inputLog||[]).length >= 2, keys: (window.__keyLog||[]).filter(e => e.k === "Enter" || e.k === "Escape") })',
    });
    assert.equal(inputVerify.isError, false);
    const verified = inputVerify.structured?.data?.value as {
      val: string;
      inputTrusted: boolean;
      keys: Array<{k: string; trusted: boolean}>;
    };
    assert.equal(verified.val, 'hello-world');
    assert.equal(verified.inputTrusted, true);
    assert.ok(verified.keys.some(e => e.k === 'Enter' && e.trusted));
    assert.ok(verified.keys.some(e => e.k === 'Escape' && e.trusted));

    // Frame listing and switching.
    const frames = await callTool('list_frames', {});
    const frameList = frames.structured?.data?.frames as Array<{
      frameIdx: number;
      name: string;
    }>;
    const child = frameList.find(f => f.name === 'child-frame');
    assert.ok(child);

    const switched = await callTool('select_frame', {frameIdx: child.frameIdx});
    assert.equal(switched.isError, false);
    const inFrame = await callTool('evaluate_script', {
      function: '() => document.getElementById("in-frame")?.textContent',
    });
    assert.match(inFrame.text, /hello-iframe/);
    const backToMain = await callTool('select_frame', {frameIdx: 0});
    assert.equal(backToMain.isError, false);

    // Clear site data removes visible cookie.
    const cleared = await callTool('clear_site_data', {});
    assert.equal(cleared.isError, false);
    const cookieAfter = await callTool('evaluate_script', {
      function: '() => document.cookie',
    });
    assert.doesNotMatch(cookieAfter.text, /visible=v1/);

    // Cross-page scoping: open page B, list_pages, then switch back to A.
    const pageB = await callTool('new_page', {url: `${baseUrl}/b`});
    assert.equal(pageB.isError, false);
    const listedPages = await callTool('list_pages', {});
    assert.equal(listedPages.isError, false);
    const pages = listedPages.structured?.data?.pages as Array<{
      pageIdx: number;
      url: string;
    }>;
    const pageAIdx = pages.find(p => p.url.endsWith('/a'))?.pageIdx;
    assert.notEqual(pageAIdx, undefined);
    await callTool('select_page', {pageIdx: pageAIdx});
  });

  await test('websocket: lazy capture, frame listing, pattern analysis, and frame detail', async () => {
    // Initialize lazy WebSocket capability first, then open WS page.
    const initWs = await callTool('list_websocket_connections', {});
    assert.equal(initWs.isError, false);
    assert.equal(initWs.structured?.data?.captureJustStarted, true);

    await callTool('new_page', {url: `${baseUrl}/ws-page`});

    let connections: Array<{wsid: number; frameCount: number}> = [];
    for (let i = 0; i < 40; i++) {
      const listed = await callTool('list_websocket_connections', {});
      assert.equal(listed.structured?.data?.captureJustStarted, undefined);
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

  await test('emulate_device, set_blocked_urls, and special breakpoints (XHR, exception, event, DOM)', async () => {
    // Switch back to page A.
    const listedPages = await callTool('list_pages', {});
    const pages = listedPages.structured?.data?.pages as Array<{
      pageIdx: number;
      url: string;
    }>;
    const pageAIdx = pages.find(p => p.url.endsWith('/a'))?.pageIdx;
    assert.notEqual(pageAIdx, undefined);
    await callTool('select_page', {pageIdx: pageAIdx});

    // 1. Mobile emulation (preset=iphone): real HTTP UA + viewport + touch, then reset.
    const emu = await callTool('emulate_device', {preset: 'iphone'});
    assert.equal(emu.isError, false);
    assert.equal(emu.structured?.data?.active, true);
    assert.equal(emu.structured?.data?.width, 390);

    await callTool('navigate_page', {url: `${baseUrl}/b`});
    const mobileProbe = await callTool('evaluate_script', {
      function:
        '() => ({ serverUa: document.getElementById("ua")?.textContent, w: window.innerWidth, touch: navigator.maxTouchPoints })',
    });
    const probeVal = mobileProbe.structured?.data?.value as {
      serverUa: string;
      w: number;
      touch: number;
    };
    assert.match(probeVal.serverUa, /iPhone/);
    assert.equal(probeVal.w, 390);
    assert.ok(probeVal.touch > 0);

    const resetEmu = await callTool('emulate_device', {reset: true});
    assert.equal(resetEmu.isError, false);
    assert.equal(resetEmu.structured?.data?.active, false);

    await callTool('navigate_page', {url: `${baseUrl}/b`});
    const desktopProbe = await callTool('evaluate_script', {
      function: '() => document.getElementById("ua")?.textContent',
    });
    assert.doesNotMatch(desktopProbe.text, /iPhone/);

    // Return to /a for blocked URL & special breakpoint tests.
    await callTool('navigate_page', {url: `${baseUrl}/a`});

    // 2. Network URL blocking: blocks matching requests and unblocks with [].
    fixtureState.blockedHits = 0;
    const blocked = await callTool('set_blocked_urls', {
      urls: ['*blocked-script.js*'],
    });
    assert.equal(blocked.isError, false);
    assert.equal(blocked.structured?.data?.count, 1);

    const blockedFetch = await callTool('evaluate_script', {
      function:
        'async () => { try { await fetch("/blocked-script.js"); return "ok"; } catch (e) { return "blocked:" + e.name; } }',
    });
    assert.match(blockedFetch.text, /blocked:/);
    assert.equal(fixtureState.blockedHits, 0);

    const unblocked = await callTool('set_blocked_urls', {urls: []});
    assert.equal(unblocked.isError, false);
    const url = '/blocked-script.js';
    const xhr = await callTool('break_on_xhr', {url});
    assert.equal(xhr.isError, false, xhr.text);
    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { setTimeout(() => { window.unblocked = fetch("/blocked-script.js").then(r => r.status); }, 20); }',
    });
    const fetchPause = await waitForPaused();
    assert.equal(fetchPause.structured?.data?.reason, 'XHR');
    const removed = await callTool('remove_breakpoint', {
      action: 'remove_xhr',
      url,
    });
    assert.equal(removed.isError, false, removed.text);
    await callTool('pause_or_resume', {action: 'resume'});
    const unblockedFetch = await callTool('evaluate_script', {
      mainWorld: true,
      function: '() => window.unblocked',
    });
    assert.equal(unblockedFetch.structured?.data?.value, 200);
    assert.equal(fixtureState.blockedHits, 1);

    // 3. Pause on caught exceptions.
    const excOn = await callTool('set_pause_on_exceptions', {state: 'all'});
    assert.equal(excOn.isError, false);
    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { setTimeout(() => { try { throw new Error("caught-secret"); } catch (e) { window.__caughtMsg = e.message; } }, 30); return "scheduled"; }',
    });
    const excPaused = await waitForPaused();
    assert.equal(excPaused.structured?.data?.reason, 'exception');
    await callTool('pause_or_resume', {action: 'resume'});
    await callTool('set_pause_on_exceptions', {state: 'none'});
    const caughtMsg = await callTool('evaluate_script', {
      mainWorld: true,
      function: '() => window.__caughtMsg',
    });
    assert.match(caughtMsg.text, /caught-secret/);

    // 4. Event listener breakpoint (click).
    const evBp = await callTool('break_on_event', {eventName: 'click'});
    assert.equal(evBp.isError, false);
    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { setTimeout(() => document.getElementById("act-btn").click(), 30); return "scheduled"; }',
    });
    await waitForPaused();
    await callTool('pause_or_resume', {action: 'resume'});
    const evRemoved = await callTool('remove_breakpoint', {
      action: 'remove_event',
      eventName: 'click',
    });
    assert.equal(evRemoved.isError, false);

    // 5. DOM mutation breakpoint (attribute-modified) + list_breakpoints + remove_dom.
    const domBp = await callTool('break_on_dom', {
      selector: '#out',
      type: 'attribute-modified',
    });
    assert.equal(domBp.isError, false);
    assert.equal(domBp.structured?.data?.restorable, false);
    const domBpId = domBp.structured?.data?.breakpointId as string;

    const listedBps = await callTool('list_breakpoints', {});
    assert.equal(listedBps.structured?.data?.pauseOnExceptions, 'none');
    assert.ok(
      (
        listedBps.structured?.data?.breakpoints as Array<{
          kind: string;
          breakpointId?: string;
        }>
      ).some(b => b.kind === 'dom' && b.breakpointId === domBpId),
    );

    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { setTimeout(() => document.getElementById("out").setAttribute("data-sig", "v2"), 30); return "scheduled"; }',
    });
    const domPaused = await waitForPaused();
    assert.equal(domPaused.structured?.data?.reason, 'DOM');
    await callTool('pause_or_resume', {action: 'resume'});

    const domRemoved = await callTool('remove_breakpoint', {
      action: 'remove_dom',
      breakpointId: domBpId,
    });
    assert.equal(domRemoved.isError, false);

    // 6. Browser dialogs (alert/confirm) must auto-dismiss without deadlocking
    // subsequent MCP tool calls.
    const alertEval = await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { alert("blocking-alert"); const ok = confirm("blocking-confirm"); return {resumed: true, ok}; }',
    });
    assert.equal(alertEval.isError, false);
    assert.deepEqual(alertEval.structured?.data?.value, {
      resumed: true,
      ok: false,
    });

    const pagesAfterAlert = await callTool('list_pages', {});
    assert.equal(pagesAfterAlert.isError, false);
  });

  await test('lifecycle integrity: initiator 1:1 pairing, detached frame guard, DOM bp removal/scope, and autonomous nav resync', async () => {
    // Two post-CDP requests to the exact same URL from different functions
    // must keep their own 1:1 initiators without overwriting each other.
    await callTool('clear_network_requests', {});
    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        'async () => { async function secondFixture() { await fetch("/ran"); } async function thirdFixture() { await fetch("/ran"); } await secondFixture(); await thirdFixture(); return "done"; }',
    });
    const ranList = await callTool('list_network_requests', {
      urlFilter: '/ran',
    });
    const ranReqs = (
      ranList.structured?.data?.requests as Array<{reqid: number}>
    ).sort((a, b) => a.reqid - b.reqid);
    assert.equal(ranReqs.length, 2);

    const init2 = await callTool('get_request_initiator', {
      reqid: ranReqs[0].reqid,
    });
    const init3 = await callTool('get_request_initiator', {
      reqid: ranReqs[1].reqid,
    });
    assert.match(init2.text, /secondFixture/);
    assert.doesNotMatch(init2.text, /thirdFixture/);
    assert.match(init3.text, /thirdFixture/);

    // Initiator text line numbers and structured callFrame lineNumbers
    // must both be 1-based and match each other.
    const init2Stack = (
      init2.structured?.data?.initiator as {
        stack?: {callFrames: Array<{lineNumber: number; columnNumber: number}>};
      }
    )?.stack;
    assert.ok(init2Stack && init2Stack.callFrames.length > 0);
    const firstFrame = init2Stack.callFrames[0];
    assert.match(
      init2.text,
      new RegExp(`:${firstFrame.lineNumber}:${firstFrame.columnNumber}`),
    );

    // fill_element(clear=false) appends after existing text even if the
    // input currently has an active text selection.
    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { const inp = document.createElement("input"); inp.id = "sel-inp"; inp.value = "hello"; document.body.appendChild(inp); inp.focus(); inp.select(); return inp.value; }',
    });
    const appendRes = await callTool('fill_element', {
      selector: '#sel-inp',
      value: '-world',
      clear: false,
    });
    assert.equal(appendRes.isError, false);
    const appendVal = await callTool('evaluate_script', {
      mainWorld: true,
      function: '() => document.getElementById("sel-inp")?.value',
    });
    assert.equal(appendVal.structured?.data?.value, 'hello-world');

    // An invalid timezone must leave the user agent unchanged.
    const badEmu = await callTool('emulate_device', {
      preset: 'iphone',
      timezoneId: 'Not/A_Real_Zone',
    });
    assert.equal(badEmu.isError, true);
    assert.equal(badEmu.structured?.error?.code, 'INVALID_ARGUMENT');
    const validZone = await callTool('emulate_device', {timezoneId: 'UTC'});
    assert.equal(validZone.isError, false, validZone.text);
    const invalidZone = await callTool('emulate_device', {
      timezoneId: 'No/Zone',
    });
    assert.equal(invalidZone.structured?.error?.code, 'INVALID_ARGUMENT');
    await callTool('emulate_device', {reset: true});
    const uaAfterBadEmu = await callTool('evaluate_script', {
      function: '() => navigator.userAgent',
    });
    assert.doesNotMatch(
      String(uaAfterBadEmu.structured?.data?.value),
      /iPhone/,
    );

    // Setting a second DOM breakpoint must NOT invalidate removal of the
    // first, and duplicate registration must deduplicate to the same ID.
    const domA1 = await callTool('break_on_dom', {
      selector: '#out',
      type: 'attribute-modified',
    });
    assert.equal(domA1.isError, false);
    const domAId = domA1.structured?.data?.breakpointId as string;

    const domADup = await callTool('break_on_dom', {
      selector: '#out',
      type: 'attribute-modified',
    });
    assert.equal(domADup.isError, false);
    assert.equal(domADup.structured?.data?.breakpointId, domAId);

    const domB = await callTool('break_on_dom', {
      selector: '#act-btn',
      type: 'attribute-modified',
    });
    assert.equal(domB.isError, false);
    const domBId = domB.structured?.data?.breakpointId as string;

    const remA = await callTool('remove_breakpoint', {
      action: 'remove_dom',
      breakpointId: domAId,
    });
    assert.equal(remA.isError, false);

    // Mutating #out after removing domA MUST NOT pause Chrome!
    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { document.getElementById("out").setAttribute("data-after-del", "1"); return "mutated"; }',
    });
    const pauseCheck = await callTool('get_paused_info', {
      includeScopes: false,
    });
    assert.equal(pauseCheck.structured?.data?.paused, false);
    await callTool('remove_breakpoint', {
      action: 'remove_dom',
      breakpointId: domBId,
    });

    // Same-origin iframe DOM breakpoint targets the selected iframe's
    // document, NOT the main document.
    const framesList = await callTool('list_frames', {});
    const sameOriginFrame = (
      framesList.structured?.data?.frames as Array<{
        frameIdx: number;
        url: string;
      }>
    ).find(f => f.url.endsWith('/frame'));
    assert.ok(sameOriginFrame);
    const readClicks = async () => {
      const result = await callTool('evaluate_script', {
        mainWorld: true,
        function: '() => window.__clicked ?? 0',
      });
      assert.equal(result.isError, false, result.text);
      return result.structured?.data?.value;
    };
    const clicksBefore = await readClicks();
    await callTool('select_frame', {frameIdx: sameOriginFrame.frameIdx});

    const iframeDomBp = await callTool('break_on_dom', {
      selector: '#in-frame',
      type: 'attribute-modified',
    });
    assert.equal(iframeDomBp.isError, false);
    const iframeDomId = iframeDomBp.structured?.data?.breakpointId as string;

    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { setTimeout(() => document.getElementById("in-frame").setAttribute("data-hit", "yes"), 30); return "scheduled"; }',
    });
    const iframePaused = await waitForPaused();
    assert.equal(iframePaused.structured?.data?.reason, 'DOM');
    await callTool('pause_or_resume', {action: 'resume'});
    await callTool('remove_breakpoint', {
      action: 'remove_dom',
      breakpointId: iframeDomId,
    });

    // Async iframe removal by page JS invalidates frame selection instead
    // of silently clicking the main page's #act-btn.
    const normalPages = await callTool('list_pages', {});
    assert.equal(
      normalPages.structured?.data?.frameSelectionInvalidated,
      undefined,
    );
    assert.match(
      String(normalPages.structured?.summary),
      /\d+ pages?, selected page \d+/,
    );
    await callTool('evaluate_script', {
      mainWorld: true,
      function: '() => { window.frameElement?.remove(); return "removed"; }',
    });
    const clickAfterDetach = await callTool('click_element', {
      selector: '#act-btn',
    });
    assert.equal(clickAfterDetach.isError, true);
    assert.equal(clickAfterDetach.structured?.error?.code, 'CONFLICT');
    const invalidatedPages = await callTool('list_pages', {});
    assert.equal(
      invalidatedPages.structured?.data?.frameSelectionInvalidated,
      true,
    );
    assert.match(invalidatedPages.text, /Invalidated/);

    // Explicit recovery via select_frame(0) restores main frame.
    const backMain = await callTool('select_frame', {frameIdx: 0});
    assert.equal(backMain.isError, false);

    const restoredPages = await callTool('list_pages', {});
    assert.equal(
      restoredPages.structured?.data?.frameSelectionInvalidated,
      undefined,
    );
    assert.equal(await readClicks(), clicksBefore);

    // Autonomous page-initiated navigation clears stale DOM breakpoints
    // and resyncs scripts so old-page scripts do not linger in list_scripts.
    await callTool('break_on_dom', {
      selector: '#out',
      type: 'attribute-modified',
    });
    await callTool('evaluate_script', {
      mainWorld: true,
      function: `() => { window.location.href = '${baseUrl}/b'; return 'navigating'; }`,
    });
    // Wait until page URL actually reaches /b.
    for (let i = 0; i < 40; i++) {
      const ps = await callTool('list_pages', {});
      const selectedPage = (
        ps.structured?.data?.pages as Array<{url: string; selected: boolean}>
      ).find(p => p.selected);
      if (selectedPage?.url.endsWith('/b')) {
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }

    const bpsAfterAutoNav = await callTool('list_breakpoints', {});
    assert.equal(
      (
        bpsAfterAutoNav.structured?.data?.breakpoints as Array<{kind: string}>
      ).some(b => b.kind === 'dom'),
      false,
    );
    const scriptsAfterAutoNav = await callTool('list_scripts', {});
    const urlsAfterAutoNav = (
      scriptsAfterAutoNav.structured?.data?.scripts as Array<{
        url: string | null;
      }>
    )
      .map(s => s.url)
      .filter((u): u is string => typeof u === 'string');
    assert.equal(
      urlsAfterAutoNav.some(u => u.endsWith('/bundle.js')),
      false,
      `Stale /bundle.js should not remain after autonomous nav, got: ${JSON.stringify(urlsAfterAutoNav)}`,
    );
  });

  await test('deep edge cases: focusable press_key, number/email append, SPA pushState DOM/WS, hasTouch=false, nested OOPIF, and WS payloads', async () => {
    await callTool('navigate_page', {url: `${baseUrl}/a`});

    // press_key rejects unfocusable div and disabled button without
    // sending keystrokes to the previously focused input.
    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { const inp = document.createElement("input"); inp.id = "k-inp"; const div = document.createElement("div"); div.id = "k-div"; div.textContent = "plain"; const btn = document.createElement("button"); btn.id = "k-dis"; btn.textContent = "off"; btn.disabled = true; document.body.append(inp, div, btn); inp.focus(); return "ready"; }',
    });
    const pressDiv = await callTool('press_key', {
      selector: '#k-div',
      key: 'x',
    });
    assert.equal(pressDiv.isError, true);
    assert.equal(pressDiv.structured?.error?.code, 'PRECONDITION_FAILED');

    const pressDis = await callTool('press_key', {
      selector: '#k-dis',
      key: 'z',
    });
    assert.equal(pressDis.isError, true);
    assert.equal(pressDis.structured?.error?.code, 'PRECONDITION_FAILED');

    const inpVal = await callTool('evaluate_script', {
      mainWorld: true,
      function: '() => document.getElementById("k-inp")?.value',
    });
    assert.equal(inpVal.structured?.data?.value, '');

    // fill_element(clear=false) appends to selected number and email inputs.
    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { const n = document.createElement("input"); n.id = "num-inp"; n.type = "number"; n.value = "123"; const e = document.createElement("input"); e.id = "mail-inp"; e.type = "email"; e.value = "a@b.c"; document.body.append(n, e); n.focus(); n.select(); return "ok"; }',
    });
    const numAppend = await callTool('fill_element', {
      selector: '#num-inp',
      value: '4',
      clear: false,
    });
    assert.equal(numAppend.isError, false);
    const numVal = await callTool('evaluate_script', {
      mainWorld: true,
      function: '() => document.getElementById("num-inp")?.value',
    });
    assert.equal(numVal.structured?.data?.value, '1234');

    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { const e = document.getElementById("mail-inp"); e.focus(); e.select(); return "ok"; }',
    });
    const mailAppend = await callTool('fill_element', {
      selector: '#mail-inp',
      value: 'Z',
      clear: false,
    });
    assert.equal(mailAppend.isError, false);
    const mailVal = await callTool('evaluate_script', {
      mainWorld: true,
      function: '() => document.getElementById("mail-inp")?.value',
    });
    assert.equal(mailVal.structured?.data?.value, 'a@b.cZ');

    // emulate_device supports hasTouch=false and desktop mobile=false.
    const noTouch = await callTool('emulate_device', {hasTouch: false});
    assert.equal(noTouch.isError, false);
    const desktopEmu = await callTool('emulate_device', {
      width: 600,
      height: 800,
      mobile: false,
    });
    assert.equal(desktopEmu.isError, false);
    await callTool('emulate_device', {reset: true});

    // SPA history.pushState keeps DOM breakpoint listed and removable.
    const spaDom = await callTool('break_on_dom', {
      selector: '#out',
      type: 'attribute-modified',
    });
    assert.equal(spaDom.isError, false);
    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { history.pushState({}, "", "/spa-route"); return location.pathname; }',
    });
    const bpsAfterPush = await callTool('list_breakpoints', {});
    assert.ok(
      (
        bpsAfterPush.structured?.data?.breakpoints as Array<{kind: string}>
      ).some(b => b.kind === 'dom'),
    );
    const remAllSpa = await callTool('remove_breakpoint', {
      action: 'remove_all',
    });
    assert.equal(remAllSpa.isError, false);
    assert.equal(
      (remAllSpa.structured?.data?.removed as {domCount: number}).domCount,
      1,
    );
    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { document.getElementById("out").setAttribute("data-spa", "1"); return "ok"; }',
    });
    const pausedAfterSpaRem = await callTool('get_paused_info', {
      includeScopes: false,
    });
    assert.equal(pausedAfterSpaRem.structured?.data?.paused, false);

    // Child iframe navigating clears its DOM breakpoint from list_breakpoints.
    const framesA = await callTool('list_frames', {});
    const childA = (
      framesA.structured?.data?.frames as Array<{frameIdx: number; url: string}>
    ).find(f => f.url.endsWith('/frame'));
    assert.ok(childA);
    await callTool('select_frame', {frameIdx: childA.frameIdx});
    const childDom = await callTool('break_on_dom', {
      selector: '#in-frame',
      type: 'attribute-modified',
    });
    assert.equal(childDom.isError, false);
    await callTool('evaluate_script', {
      mainWorld: true,
      function: `() => { window.location.href = '${baseUrl}/b'; return 'nav'; }`,
    });
    for (let i = 0; i < 30; i++) {
      const fl = await callTool('list_frames', {});
      const moved = (fl.structured?.data?.frames as Array<{url: string}>).some(
        f => f.url.endsWith('/b'),
      );
      if (moved) break;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    const bpsAfterChildNav = await callTool('list_breakpoints', {});
    assert.equal(
      (
        bpsAfterChildNav.structured?.data?.breakpoints as Array<{kind: string}>
      ).some(b => b.kind === 'dom'),
      false,
    );
    await callTool('select_frame', {frameIdx: 0});

    // OOPIF with nested inner iframe supports break_on_dom,
    // OOPIF transitioning to same-origin /a refreshes cleanly, and detached
    // iframe blocks set_breakpoint.
    await callTool('navigate_page', {url: `${baseUrl}/oopif-host`});
    let xsiteIdx: number | undefined;
    for (let i = 0; i < 40; i++) {
      const fl = await callTool('list_frames', {});
      const match = (
        fl.structured?.data?.frames as Array<{
          frameIdx: number;
          name: string;
          url: string;
        }>
      ).find(f => f.name === 'xsite' && f.url.includes('/oopif'));
      if (match) {
        xsiteIdx = match.frameIdx;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.notEqual(xsiteIdx, undefined);
    await callTool('select_frame', {frameIdx: xsiteIdx});

    // Add nested inner iframe inside the OOPIF and set break_on_dom (#07).
    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { const sub = document.createElement("iframe"); sub.src = "about:blank"; document.body.appendChild(sub); return "nested"; }',
    });
    const nestedDom = await callTool('break_on_dom', {
      selector: '#oopif-tag',
      type: 'attribute-modified',
    });
    assert.equal(nestedDom.isError, false);
    await callTool('remove_breakpoint', {
      action: 'remove_dom',
      breakpointId: nestedDom.structured?.data?.breakpointId as string,
    });

    // Transition OOPIF to same-origin /a (#05): scripts refresh cleanly and
    // re-selecting the transitioned iframe does not fail with closed target.
    await callTool('evaluate_script', {
      mainWorld: true,
      function: `() => { window.location.href = '${baseUrl}/a'; return 'same-origin'; }`,
    });
    for (let i = 0; i < 40; i++) {
      const fl = await callTool('list_frames', {});
      const moved = (
        fl.structured?.data?.frames as Array<{name: string; url: string}>
      ).find(f => f.name === 'xsite' && f.url.endsWith('/a'));
      if (moved) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const scriptsAfterTransition = await callTool('list_scripts', {});
    assert.equal(scriptsAfterTransition.isError, false);
    const transitionUrls = (
      scriptsAfterTransition.structured?.data?.scripts as Array<{
        url: string | null;
      }>
    )
      .map(s => s.url)
      .filter((u): u is string => typeof u === 'string');
    assert.ok(transitionUrls.some(u => u.endsWith('/bundle.js')));

    await callTool('select_frame', {frameIdx: 0});
    const flAfter = await callTool('list_frames', {});
    const sameOriginChild = (
      flAfter.structured?.data?.frames as Array<{
        frameIdx: number;
        name: string;
      }>
    ).find(f => f.name === 'xsite');
    assert.ok(sameOriginChild);
    const reselect = await callTool('select_frame', {
      frameIdx: sameOriginChild.frameIdx,
    });
    assert.equal(reselect.isError, false);

    // Remove selected child frame and verify set_breakpoint fails with CONFLICT.
    await callTool('evaluate_script', {
      mainWorld: true,
      function: '() => { window.frameElement?.remove(); return "gone"; }',
    });
    const bpAfterDetach = await callTool('set_breakpoint', {
      text: '__hostOnlyScript',
    });
    assert.equal(bpAfterDetach.isError, true);
    assert.equal(bpAfterDetach.structured?.error?.code, 'CONFLICT');
    await callTool('select_frame', {frameIdx: 0});

    // A pushState must preserve the socket and its timestamped payloads.
    const wsStart = Date.now();
    await callTool('navigate_page', {url: `${baseUrl}/ws-page`});
    let wsId: number | undefined;
    for (let i = 0; i < 40; i++) {
      const wsList = await callTool('list_websocket_connections', {});
      const conns =
        (wsList.structured?.data?.connections as Array<{
          wsid: number;
          frameCount: number;
        }>) ?? [];
      if (conns.length > 0 && conns[0].frameCount >= 4) {
        wsId = conns[0].wsid;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    assert.notEqual(wsId, undefined);

    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { history.pushState({}, "", "/ws-spa-route"); ws.send(JSON.stringify({op: "ping", seq: 3})); return "sent"; }',
    });
    let finalCount = 0;
    for (let i = 0; i < 40; i++) {
      const wsList = await callTool('list_websocket_connections', {});
      const conns =
        (wsList.structured?.data?.connections as Array<{
          wsid: number;
          frameCount: number;
        }>) ?? [];
      const match = conns.find(c => c.wsid === wsId);
      if (match && match.frameCount >= 6) {
        finalCount = match.frameCount;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    assert.ok(
      finalCount >= 6,
      `Expected >=6 WS frames after pushState, got ${finalCount}`,
    );

    const analyzedWs = await callTool('get_websocket_messages', {
      wsid: wsId,
      analyze: true,
    });
    const firstGroupId = (
      analyzedWs.structured?.data?.groups as Array<{id: string}>
    )[0].id;
    const groupWithPayload = await callTool('get_websocket_messages', {
      wsid: wsId,
      groupId: firstGroupId,
      includePayload: true,
    });
    assert.equal(groupWithPayload.isError, false);
    const payloadFrames = groupWithPayload.structured?.data?.frames as Array<{
      timestamp: number;
      payloadData: string;
    }>;
    assert.ok(payloadFrames && payloadFrames.length > 0);
    assert.ok(payloadFrames[0].payloadData.length > 0);
    assert.ok(
      payloadFrames[0].timestamp >= wsStart - 1000 &&
        payloadFrames[0].timestamp <= Date.now() + 1000,
    );

    // Track this socket through closure and expiry in the navigation window.
    const close = await callTool('evaluate_script', {
      mainWorld: true,
      function: '() => { ws.close(); return true; }',
    });
    assert.equal(close.isError, false, close.text);
    const socketStatus = async () => {
      const list = await callTool('list_websocket_connections', {
        includePreservedConnections: true,
      });
      assert.equal(list.isError, false, list.text);
      return (
        list.structured?.data?.connections as Array<{
          wsid: number;
          status: string;
        }>
      ).find(c => c.wsid === wsId)?.status;
    };
    for (let i = 0; i < 20 && (await socketStatus()) !== 'closed'; i++) {
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    assert.equal(await socketStatus(), 'closed');
    for (let n = 1; n <= 3; n++) {
      const nav = await callTool('navigate_page', {
        url: `${baseUrl}/b?nav=${n}`,
      });
      assert.equal(nav.isError, false, nav.text);
      assert.equal(await socketStatus(), n < 3 ? 'closed' : undefined);
    }
  });

  await test('twin-URL iframe, child pushState/reload/detach, shadow/wrapper/redirect focus, hash/failed nav', async () => {
    // Same-URL unnamed same-origin iframe must scope break_on_dom to the
    // iframe document, NOT the main page.
    await callTool('navigate_page', {url: `${baseUrl}/twin`});
    let twinChildIdx: number | undefined;
    for (let i = 0; i < 40; i++) {
      const fl = await callTool('list_frames', {});
      const child = (
        fl.structured?.data?.frames as Array<{frameIdx: number; url: string}>
      ).find(f => f.frameIdx > 0 && f.url.endsWith('/twin'));
      if (child) {
        twinChildIdx = child.frameIdx;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    assert.notEqual(twinChildIdx, undefined);
    await callTool('select_frame', {frameIdx: twinChildIdx});

    const twinKidBp = await callTool('break_on_dom', {
      selector: '#kidOnly',
      type: 'attribute-modified',
    });
    assert.equal(twinKidBp.isError, false);
    const twinTopBp = await callTool('break_on_dom', {
      selector: '#topOnly',
      type: 'attribute-modified',
    });
    assert.equal(twinTopBp.isError, true);
    assert.equal(twinTopBp.structured?.error?.code, 'NOT_FOUND');

    // Child iframe history.pushState must keep DOM breakpoint listed and
    // removable via remove_all without phantom pauses.
    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { history.pushState({}, "", "/twin-child-spa"); return location.pathname; }',
    });
    const bpsAfterChildPush = await callTool('list_breakpoints', {});
    assert.ok(
      (
        bpsAfterChildPush.structured?.data?.breakpoints as Array<{kind: string}>
      ).some(b => b.kind === 'dom'),
    );
    const remChildSpa = await callTool('remove_breakpoint', {
      action: 'remove_all',
    });
    assert.equal(
      (remChildSpa.structured?.data?.removed as {domCount: number}).domCount,
      1,
    );
    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { document.getElementById("kidOnly").setAttribute("data-after", "1"); return "ok"; }',
    });
    assert.equal(
      (await callTool('get_paused_info', {includeScopes: false})).structured
        ?.data?.paused,
      false,
    );

    // Child iframe same-URL location.reload() prunes dead DOM breakpoint.
    await callTool('break_on_dom', {
      selector: '#kidOnly',
      type: 'attribute-modified',
    });
    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { window.__beforeReload = true; location.reload(); return "reloading"; }',
    });
    for (let i = 0; i < 40; i++) {
      const check = await callTool('evaluate_script', {
        mainWorld: true,
        function: '() => Boolean(window.__beforeReload)',
      });
      if (!check.isError && check.structured?.data?.value === false) {
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    const bpsAfterChildReload = await callTool('list_breakpoints', {});
    assert.equal(
      (
        bpsAfterChildReload.structured?.data?.breakpoints as Array<{
          kind: string;
        }>
      ).some(b => b.kind === 'dom'),
      false,
    );

    // Deleting iframe while main frame is selected removes its DOM bp.
    await callTool('break_on_dom', {
      selector: '#kidOnly',
      type: 'attribute-modified',
    });
    await callTool('select_frame', {frameIdx: 0});
    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { document.querySelector("iframe")?.remove(); return "removed"; }',
    });
    const bpsAfterIframeRemove = await callTool('list_breakpoints', {});
    assert.equal(
      (
        bpsAfterIframeRemove.structured?.data?.breakpoints as Array<{
          kind: string;
        }>
      ).some(b => b.kind === 'dom'),
      false,
    );

    // Main-page scriptId + DOM breakpoints survive same-origin
    // iframe navigation, failed forward nav, and #hash nav.
    await callTool('navigate_page', {url: `${baseUrl}/a`});
    const scriptsA = await callTool('list_scripts', {});
    const bundleScript = (
      scriptsA.structured?.data?.scripts as Array<{
        scriptId: string;
        url: string | null;
      }>
    ).find(s => s.url?.endsWith('/bundle.js'));
    assert.ok(bundleScript);

    const scriptBp = await callTool('set_breakpoint', {
      scriptId: bundleScript.scriptId,
      lineNumber: 1,
    });
    assert.equal(scriptBp.isError, false);
    assert.equal(scriptBp.structured?.data?.restorable, false);
    const scriptBpId = scriptBp.structured?.data?.breakpointId as string;

    const mainDomBp = await callTool('break_on_dom', {
      selector: '#out',
      type: 'attribute-modified',
    });
    assert.equal(mainDomBp.isError, false);

    // Select same-origin iframe, navigate iframe to /b, switch back to main
    // -> main page scriptId breakpoint MUST remain intact.
    const framesA = await callTool('list_frames', {});
    const childA = (
      framesA.structured?.data?.frames as Array<{frameIdx: number; url: string}>
    ).find(f => f.url.endsWith('/frame'));
    assert.ok(childA);
    await callTool('select_frame', {frameIdx: childA.frameIdx});
    await callTool('evaluate_script', {
      mainWorld: true,
      function: `() => { location.href = '${baseUrl}/b'; return 'moved'; }`,
    });
    await callTool('select_frame', {frameIdx: 0});
    const bpsAfterR3 = await callTool('list_breakpoints', {});
    assert.ok(
      (
        bpsAfterR3.structured?.data?.breakpoints as Array<{
          breakpointId?: string;
        }>
      ).some(b => b.breakpointId === scriptBpId),
      'Main page scriptId breakpoint must survive same-origin child iframe navigation',
    );

    // Failed forward nav (no next history) and #hash nav preserve both
    // scriptId breakpoint and DOM breakpoint.
    const badForward = await callTool('navigate_page', {type: 'forward'});
    assert.equal(badForward.isError, true);
    assert.equal(badForward.structured?.error?.code, 'PRECONDITION_FAILED');

    const hashNav = await callTool('navigate_page', {
      url: `${baseUrl}/a#tab`,
    });
    assert.equal(hashNav.isError, false);

    const bpsAfterHash = await callTool('list_breakpoints', {});
    const bpListAfterHash = bpsAfterHash.structured?.data
      ?.breakpoints as Array<{kind: string; breakpointId?: string}>;
    assert.ok(bpListAfterHash.some(b => b.breakpointId === scriptBpId));
    assert.ok(bpListAfterHash.some(b => b.kind === 'dom'));

    const remAllAfterHash = await callTool('remove_breakpoint', {
      action: 'remove_all',
    });
    assert.equal(
      (remAllAfterHash.structured?.data?.removed as {domCount: number})
        .domCount,
      1,
    );

    // Shadow DOM press_key succeeds, wrapper div press_key fails,
    // and focus-redirecting input fails fill_element without writing to B.
    await callTool('evaluate_script', {
      mainWorld: true,
      function: `() => {
        const host = document.createElement('div');
        host.id = 'sh-host';
        const sr = host.attachShadow({mode: 'open'});
        const sInp = document.createElement('input');
        sInp.id = 'shadowBox';
        sr.appendChild(sInp);

        const wrap = document.createElement('div');
        wrap.id = 'wrapDiv';
        const inner = document.createElement('input');
        inner.id = 'innerInp';
        wrap.appendChild(inner);

        const inpA = document.createElement('input');
        inpA.id = 'redirA';
        inpA.value = 'expected';
        const inpB = document.createElement('input');
        inpB.id = 'redirB';
        inpA.addEventListener('focus', () => inpB.focus());

        document.body.append(host, wrap, inpA, inpB);
        return 'mounted';
      }`,
    });

    // Shadow DOM input accepts press_key.
    const shadowPress = await callTool('press_key', {
      selector: '#shadowBox',
      key: 'x',
    });
    assert.equal(shadowPress.isError, false);
    const shadowVal = await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => document.getElementById("sh-host").shadowRoot.getElementById("shadowBox").value',
    });
    assert.equal(shadowVal.structured?.data?.value, 'x');

    // Wrapper div around focused inner input rejects press_key.
    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { document.getElementById("innerInp").focus(); return "ok"; }',
    });
    const wrapPress = await callTool('press_key', {
      selector: '#wrapDiv',
      key: 'q',
    });
    assert.equal(wrapPress.isError, true);
    assert.equal(wrapPress.structured?.error?.code, 'PRECONDITION_FAILED');
    const innerVal = await callTool('evaluate_script', {
      mainWorld: true,
      function: '() => document.getElementById("innerInp").value',
    });
    assert.equal(innerVal.structured?.data?.value, '');

    // Focus-redirecting input rejects fill_element for both clear=false and clear=true.
    const redirAppend = await callTool('fill_element', {
      selector: '#redirA',
      value: 'Z',
      clear: false,
    });
    assert.equal(redirAppend.isError, true);
    assert.equal(redirAppend.structured?.error?.code, 'CONFLICT');

    const redirClear = await callTool('fill_element', {
      selector: '#redirA',
      value: 'ABC',
      clear: true,
    });
    assert.equal(redirClear.isError, true);
    assert.equal(redirClear.structured?.error?.code, 'CONFLICT');

    const redirState = await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => ({a: document.getElementById("redirA").value, b: document.getElementById("redirB").value})',
    });
    assert.deepEqual(redirState.structured?.data?.value, {
      a: 'expected',
      b: '',
    });
  });

  await test('fill_element stops on redirected typing, detects cancelled edits and supports editing hosts', async () => {
    await callTool('navigate_page', {url: baseUrl + '/b'});
    const evaluate = async (fn: string) =>
      (await callTool('evaluate_script', {function: fn, mainWorld: true}))
        .structured?.data?.value;
    await evaluate(`() => {
      document.body.innerHTML = '<input id="first"><input id="second"><div contenteditable="true"><span id="inner">abc</span></div>';
      first.oninput = () => second.focus();
      return true;
    }`);
    const append = await callTool('fill_element', {
      selector: '#first',
      clear: false,
      value: 'ABC',
    });
    assert.equal(append.structured?.error?.code, 'CONFLICT');
    assert.deepEqual(await evaluate('()=>[first.value,second.value]'), [
      'A',
      '',
    ]);
    await evaluate(
      '()=>{first.oninput=null; first.onbeforeinput=e=>e.preventDefault(); return true}',
    );
    const blocked = await callTool('fill_element', {
      selector: '#first',
      value: 'abc',
    });
    assert.equal(blocked.structured?.error?.code, 'CONFLICT');
    assert.equal(await evaluate('()=>first.value'), 'A');
    const edit = await callTool('fill_element', {
      selector: '#inner',
      value: 'X',
    });
    assert.equal(edit.isError, false, edit.text);
    assert.equal(
      await evaluate(
        '()=>document.querySelector("[contenteditable]").textContent',
      ),
      'X',
    );
  });

  await test('a failed history traversal cannot restore scripts from a different target', async () => {
    await callTool('navigate_page', {url: baseUrl + '/oopif-host'});
    const scripts = async (filter: string) =>
      (await callTool('list_scripts', {filter})).structured?.data
        ?.scripts as Array<{scriptId: string}>;
    for (let i = 0; i < 50; i++) {
      const frames = (await callTool('list_frames')).structured?.data
        ?.frames as Array<{url: string}>;
      if (frames.some(f => f.url.endsWith('/oopif'))) break;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    await callTool('select_frame', {frameIdx: 1});
    assert.equal((await scripts('oopif.js')).length, 1);
    const forward = await callTool('navigate_page', {type: 'forward'});
    assert.equal(forward.structured?.error?.code, 'PRECONDITION_FAILED');
    assert.deepEqual(await scripts('oopif.js'), []);
    const [host] = await scripts('host-only.js');
    const source = await callTool('get_script_source', {
      scriptId: host.scriptId,
    });
    assert.match(String(source.structured?.data?.source), /__hostOnlyScript/);
    await callTool('select_frame', {frameIdx: 1});
    await callTool('navigate_page', {url: baseUrl + '/oopif-host#tab'});
    const target = await callTool('evaluate_script', {
      function: '()=>window===top',
      mainWorld: true,
    });
    assert.equal(target.structured?.data?.value, true);
  });

  await test('AI-native multi-turn contracts: preflight outputFile, cross-page request IDs and network detail', async () => {
    // 1. Existing outputFile without confirmOverwrite must NOT execute JavaScript.
    await callTool('navigate_page', {url: `${baseUrl}/b`});
    const existingPath = path.join(tmpOutDir, 'preflight-existing.json');
    await fs.writeFile(existingPath, '{"original":true}');
    await callTool('evaluate_script', {
      mainWorld: true,
      function: '() => { window.__preflightCounter = 0; return 0; }',
    });
    const rejectedEval = await callTool('evaluate_script', {
      mainWorld: true,
      outputFile: existingPath,
      function:
        '() => { window.__preflightCounter = (window.__preflightCounter || 0) + 1; return window.__preflightCounter; }',
    });
    assert.equal(rejectedEval.isError, true);
    assert.equal(rejectedEval.structured?.error?.code, 'CONFIRMATION_REQUIRED');
    const counterAfterReject = await callTool('evaluate_script', {
      mainWorld: true,
      function: '() => window.__preflightCounter',
    });
    assert.equal(counterAfterReject.structured?.data?.value, 0);
    assert.equal(await fs.readFile(existingPath, 'utf8'), '{"original":true}');

    const nav = await callTool('navigate_page', {url: `${baseUrl}/a`});
    const pageA = (
      nav.structured?.data?.pages as Array<{pageIdx: number; selected: boolean}>
    ).find(p => p.selected);
    assert.ok(pageA);
    const listPageA = await callTool('list_network_requests', {
      urlFilter: '/a',
    });
    assert.equal(listPageA.isError, false);
    assert.doesNotMatch(String(listPageA.structured?.summary), /^## /);
    const pageAReqs = listPageA.structured?.data?.requests as Array<{
      reqid: number;
    }>;
    assert.ok(pageAReqs.length >= 1);
    const pageAReqId = pageAReqs[0].reqid;

    const detailA = await callTool('get_network_request', {reqid: pageAReqId});
    assert.equal(detailA.isError, false);
    const detailData = detailA.structured?.data?.request as Record<
      string,
      unknown
    >;
    assert.ok(Array.isArray(detailData.requestHeaders));
    assert.ok(Array.isArray(detailData.responseHeaders));
    assert.ok(Array.isArray(detailData.timing));
    assert.equal(typeof detailData.responseBody, 'string');
    assert.ok(
      Array.isArray(detailData.setCookie) &&
        (detailData.setCookie as string[]).some(line =>
          line.includes('sid=secret-http-only'),
        ),
    );

    const newTab = await callTool('new_page', {url: `${baseUrl}/b`});
    assert.equal(newTab.isError, false);
    const crossPageLookup = await callTool('get_network_request', {
      reqid: pageAReqId,
    });
    assert.equal(crossPageLookup.isError, true);
    assert.equal(crossPageLookup.structured?.error?.code, 'NOT_FOUND');
    const listPageB = await callTool('list_network_requests', {});
    const pageBReqs = listPageB.structured?.data?.requests as Array<{
      reqid: number;
    }>;
    assert.ok(pageBReqs.length > 0);
    assert.ok(pageBReqs.every(r => r.reqid !== pageAReqId));

    const back = await callTool('select_page', {pageIdx: pageA.pageIdx});
    assert.equal(back.isError, false, back.text);
    const original = await callTool('get_network_request', {reqid: pageAReqId});
    assert.equal(original.isError, false, original.text);
  });

  await test('inline script breakpoint, reselecting a paused page, and stepping', async () => {
    await callTool('navigate_page', {url: `${baseUrl}/inline-bp`});

    // 1. search_in_sources returns document-global line/col AND script-local offset.
    const found = await callTool('search_in_sources', {
      query: 'window.targetMark',
      urlFilter: 'inline-bp',
    });
    assert.equal(found.isError, false, found.text);
    const [match] = found.structured?.data?.matches as Array<{
      scriptId: string;
      lineNumber: number;
      columnNumber: number;
      offset: number;
    }>;
    assert.ok(match);
    // HTML line 9 is "  window.targetMark = step;"
    assert.equal(match.lineNumber, 9);
    assert.equal(match.columnNumber, 2);

    // Both offset and document-global startLine/endLine read the exact target statement.
    const byOffset = await callTool('get_script_source', {
      scriptId: match.scriptId,
      offset: match.offset,
      length: 30,
    });
    assert.ok(
      String(byOffset.structured?.data?.source).startsWith('window.targetMark'),
    );
    const byLine = await callTool('get_script_source', {
      scriptId: match.scriptId,
      startLine: match.lineNumber,
      endLine: match.lineNumber,
    });
    assert.equal(
      byLine.structured?.data?.source,
      '  window.targetMark = step;',
    );

    // 2. set_breakpoint(scriptId, lineNumber, columnNumber) pauses on EXACT HTML line 9 (step === 3).
    const bpById = await callTool('set_breakpoint', {
      scriptId: match.scriptId,
      lineNumber: match.lineNumber,
      columnNumber: match.columnNumber,
    });
    assert.equal(bpById.isError, false, bpById.text);
    assert.match(bpById.text, /window\.targetMark = step;/);

    await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => { setTimeout(() => window.runInlineTarget(), 20); return true; }',
    });
    const paused1 = await waitForPaused(true);
    const pages = (await callTool('list_pages', {pageSize: 100})).structured
      ?.data?.pages as Array<{selected: boolean; pageIdx: number}>;
    const current = pages.find(page => page.selected);
    assert.ok(current);
    const reselected = await callTool('select_page', {
      pageIdx: current.pageIdx,
    });
    assert.equal(reselected.isError, false, reselected.text);
    const afterSelection = await callTool('get_paused_info', {
      includeScopes: false,
    });
    assert.equal(afterSelection.structured?.data?.paused, true);
    const frame0 = (
      paused1.structured?.data?.callFrames as Array<{
        url: string;
        location: {lineNumber: number};
      }>
    )[0];
    assert.equal(frame0.url, `${baseUrl}/inline-bp`);
    assert.equal(frame0.location.lineNumber, 9);
    assert.match(paused1.text, /step: 3/);
    assert.match(paused1.text, /__local: null/);
    for (const prefix of ['', 'async ']) {
      const result = await callTool('evaluate_script', {
        function:
          prefix + '() => [new Date(123), new Date(NaN), [7,,], Array(3)]',
        frameIndex: 0,
      });
      assert.deepEqual(
        result.structured?.data?.value,
        ['1970-01-01T00:00:00.123Z', null, [7, null], [null, null, null]],
        result.text,
      );
    }

    const stepped = await callTool('step', {direction: 'over'});
    assert.equal(stepped.isError, false, stepped.text);
    assert.match(stepped.text, /return step;/);
    assert.equal(
      (stepped.structured?.data?.callFrame as {url: string}).url,
      frame0.url,
    );
    assert.match(stepped.text, /inline-bp:10:/);

    await callTool('pause_or_resume', {action: 'resume'});
    await callTool('remove_breakpoint', {action: 'remove_all'});
  });

  await test('cross-tool coordinate matrix: plain/sourceURL inline scripts and all 5 ECMAScript line terminators', async () => {
    await callTool('navigate_page', {url: `${baseUrl}/coord-matrix`});

    const waitPausedAndVerify = async (fnName: string, label: string) => {
      await callTool('evaluate_script', {
        mainWorld: true,
        function: `() => { setTimeout(() => window.${fnName}(), 15); return true; }`,
      });
      await waitForPaused();
      // Verify we paused AT statement 2 (after __m[0]=1, BEFORE __m[1]=2).
      const state = await callTool('evaluate_script', {
        function: '() => window.__m',
      });
      assert.deepEqual(
        state.structured?.data?.value,
        [1, null, null],
        `Wrong pause statement for ${label}`,
      );
      await callTool('pause_or_resume', {action: 'resume'});
      await callTool('remove_breakpoint', {action: 'remove_all'});
    };

    const verifyCase = async (spec: {
      label: string;
      fnName: string;
      query: string;
      urlFilter: string;
      expectedLine?: number;
    }) => {
      const searchRes = await callTool('search_in_sources', {
        query: spec.query,
        urlFilter: spec.urlFilter,
      });
      assert.equal(
        searchRes.isError,
        false,
        `${spec.label}: ${searchRes.text}`,
      );
      const [hit] = searchRes.structured?.data?.matches as Array<{
        scriptId: string;
        lineNumber: number;
        columnNumber: number;
        offset: number;
      }>;
      assert.ok(hit, `${spec.label}: expected search match`);
      assert.ok(Number.isInteger(hit.columnNumber));
      assert.ok(Number.isInteger(hit.offset));
      if (spec.expectedLine !== undefined) {
        assert.equal(
          hit.lineNumber,
          spec.expectedLine,
          `${spec.label}: unexpected lineNumber`,
        );
      }

      // Verify offset slice and line-range read BOTH return the exact target.
      const byOffset = await callTool('get_script_source', {
        scriptId: hit.scriptId,
        offset: hit.offset,
        length: spec.query.length,
      });
      assert.equal(byOffset.structured?.data?.source, spec.query, spec.label);
      const byLine = await callTool('get_script_source', {
        scriptId: hit.scriptId,
        startLine: hit.lineNumber,
        endLine: hit.lineNumber,
      });
      assert.equal(byLine.isError, false, `${spec.label}: ${byLine.text}`);
      assert.ok(
        String(byLine.structured?.data?.source).includes(spec.query),
        `${spec.label}: startLine/endLine missed query`,
      );

      // Verify set_breakpoint(scriptId, lineNumber, columnNumber) pauses at exact statement.
      const bpId = await callTool('set_breakpoint', {
        scriptId: hit.scriptId,
        lineNumber: hit.lineNumber,
        columnNumber: hit.columnNumber,
      });
      assert.equal(bpId.isError, false, `${spec.label} byId: ${bpId.text}`);
      await waitPausedAndVerify(spec.fnName, `${spec.label} (by scriptId)`);

      // Verify set_breakpoint(text=...) ALSO pauses at exact statement.
      const bpText = await callTool('set_breakpoint', {
        text: spec.query,
        urlFilter: spec.urlFilter,
      });
      assert.equal(
        bpText.isError,
        false,
        `${spec.label} byText: ${bpText.text}`,
      );
      await waitPausedAndVerify(spec.fnName, `${spec.label} (by text)`);
    };

    // 4 inline script variants (plain vs sourceURL x multi-line vs single-line)
    await verifyCase({
      label: 'plain multi-line inline',
      fnName: 'plainMulti',
      query: 'window.__m[1] = 2; // markPlainMulti',
      urlFilter: 'coord-matrix',
    });
    await verifyCase({
      label: 'plain single-line inline',
      fnName: 'plainSingle',
      query: 'window.__m[1] = 2; /* markPlainSingle */',
      urlFilter: 'coord-matrix',
    });
    await verifyCase({
      label: 'sourceURL multi-line inline',
      fnName: 'namedMulti',
      query: 'window.__m[1] = 2; // markNamedMulti',
      urlFilter: 'fixture-named-multi.js',
      expectedLine: 5,
    });
    await verifyCase({
      label: 'sourceURL single-line inline',
      fnName: 'namedSingle',
      query: 'window.__m[1] = 2; /* markNamedSingle */',
      urlFilter: 'fixture-named-single.js',
      expectedLine: 1,
    });

    // 5 ECMAScript line terminators (LF, CRLF, CR, U+2028, U+2029)
    for (const [slug, tag] of [
      ['lt-lf.js', 'LF'],
      ['lt-crlf.js', 'CRLF'],
      ['lt-cr.js', 'CR'],
      ['lt-ls.js', 'LS'],
      ['lt-ps.js', 'PS'],
    ] as const) {
      await verifyCase({
        label: `line terminator ${tag}`,
        fnName: `runLT_${tag}`,
        query: `window.__m[1] = 2; // markLT_${tag}`,
        urlFilter: slug,
        expectedLine: 3,
      });
    }
  });

  await test('evaluate_script saves cross-realm buffers and respects DataView boundaries', async () => {
    await callTool('navigate_page', {url: baseUrl + '/a'});
    for (const [name, expression, expected] of [
      ['foreign', 'new frames[0].Uint8Array([10,20,30]).buffer', [10, 20, 30]],
      ['empty', 'new DataView(new Uint8Array([11,22,33]).buffer,1,0)', []],
      [
        'slice',
        'new DataView(new Uint8Array([11,22,33]).buffer,1,2)',
        [22, 33],
      ],
    ] as const) {
      const outputFile = path.join(tmpOutDir, name + '.bin');
      const saved = await callTool('evaluate_script', {
        function: '()=>' + expression,
        mainWorld: true,
        outputFile,
      });
      assert.equal(
        saved.structured?.data?.resultType,
        'binary_file',
        saved.text,
      );
      assert.deepEqual([...(await fs.readFile(outputFile))], expected);
    }
    const spoof = await callTool('evaluate_script', {
      function: "()=>({[Symbol.toStringTag]:'ArrayBuffer',n:3})",
      mainWorld: true,
    });
    assert.deepEqual(spoof.structured?.data?.value, {n: 3});
  });

  await test('undefined results leave existing output untouched after JavaScript runs', async () => {
    const outputFile = path.join(tmpOutDir, 'prior.json');
    await fs.writeFile(outputFile, '42');
    const result = await callTool('evaluate_script', {
      mainWorld: true,
      function: '()=>{window.ranOnce=1}',
      outputFile,
      confirmOverwrite: true,
    });
    assert.equal(result.structured?.error?.code, 'PRECONDITION_FAILED');
    assert.equal(result.structured?.error?.retryable, false);
    assert.match(
      result.text,
      /already executed.*undefined.*No file was written/,
    );
    assert.equal(await fs.readFile(outputFile, 'utf8'), '42');
    const state = await callTool('evaluate_script', {
      mainWorld: true,
      function: '()=>window.ranOnce',
    });
    assert.equal(state.structured?.data?.value, 1);
  });

  await test('init script IDs are unique across tabs and clear uses the correct CDP identifier', async () => {
    const first = await callTool('add_init_script', {
      source: 'window.onA=true',
    });
    const id = first.structured?.data?.id;
    assert.ok(id);
    await callTool('new_page', {url: baseUrl + '/b'});
    const second = await callTool('add_init_script', {
      source: 'window.onB=true',
    });
    const secondId = second.structured?.data?.id;
    assert.ok(Number(secondId) > Number(id));
    const stale = await callTool('remove_init_script', {id});
    assert.equal(stale.structured?.error?.code, 'NOT_FOUND');
    const readHook = async () => {
      await callTool('navigate_page', {type: 'reload'});
      const state = await callTool('evaluate_script', {
        mainWorld: true,
        function: '()=>!!window.onB',
      });
      return state.structured?.data?.value;
    };
    assert.equal(await readHook(), true);
    const cleared = await callTool('remove_init_script', {all: true});
    assert.deepEqual(cleared.structured?.data?.removedIds, [secondId]);
    assert.equal(await readHook(), false);
  });

  await test('take_screenshot exposes CSS viewport metadata and click_element(x, y) clicks Closed Shadow DOM with isTrusted=true', async () => {
    await callTool('navigate_page', {url: baseUrl + '/b'});

    const shot = await callTool('take_screenshot', {format: 'png'});
    assert.equal(shot.structured?.ok, true, shot.text);
    const vp = shot.structured?.data?.viewport as
      | {width: number; height: number; devicePixelRatio: number}
      | undefined;
    assert.ok(vp && vp.width > 0 && vp.height > 0 && vp.devicePixelRatio > 0);

    // Mount a Closed Shadow DOM 130x24 opacity:0 checkbox and record click trust
    const mounted = await callTool('evaluate_script', {
      mainWorld: true,
      function: `() => {
        const host = document.createElement('div');
        host.style.cssText = 'position:fixed;left:40px;top:40px;width:130px;height:24px;z-index:99999;';
        document.body.appendChild(host);
        const sr = host.attachShadow({mode: 'closed'});
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.style.cssText = 'display:block;width:130px;height:24px;opacity:0;margin:0;cursor:pointer;';
        sr.appendChild(cb);
        window.__closedClick = null;
        cb.addEventListener('click', e => {
          window.__closedClick = {isTrusted: e.isTrusted, checked: cb.checked};
        });
        return {shadowRootIsNull: host.shadowRoot === null};
      }`,
    });
    assert.deepEqual(mounted.structured?.data?.value, {shadowRootIsNull: true});

    // Out-of-bounds coordinate click is rejected cleanly
    const oob = await callTool('click_element', {
      x: vp.width + 50,
      y: 10,
    });
    assert.equal(oob.structured?.error?.code, 'INVALID_ARGUMENT');

    // In-bounds top-page CSS viewport coordinate click pierces Closed Shadow DOM
    const clicked = await callTool('click_element', {x: 80, y: 52});
    assert.equal(clicked.structured?.ok, true, clicked.text);
    assert.deepEqual(clicked.structured?.data, {
      action: 'click',
      x: 80,
      y: 52,
    });

    const clickState = await callTool('evaluate_script', {
      mainWorld: true,
      function: '() => window.__closedClick',
    });
    assert.deepEqual(clickState.structured?.data?.value, {
      isTrusted: true,
      checked: true,
    });
  });

  await test('add_init_script(allFrames: true) injects into cross-origin OOPIF at document_start without HTML rewriting', async () => {
    // 1. Default allFrames=false must NOT leak into cross-origin OOPIF
    const mainOnly = await callTool('add_init_script', {
      name: 'main-session-only',
      source: 'window.__mainOnly = (window.__mainOnly || 0) + 1;',
    });
    assert.equal(mainOnly.structured?.ok, true, mainOnly.text);
    assert.equal(mainOnly.structured?.data?.allFrames, false);

    // 2. allFrames=true injects into main frame AND cross-origin OOPIF at document_start
    const crossHook = await callTool('add_init_script', {
      name: 'all-frames-hook',
      allFrames: true,
      source: 'window.__allFramesHook = (window.__allFramesHook || 0) + 1;',
    });
    assert.equal(crossHook.structured?.ok, true, crossHook.text);
    assert.equal(crossHook.structured?.data?.allFrames, true);

    const listed = await callTool('list_init_scripts', {});
    const scripts = listed.structured?.data?.scripts as Array<{
      id: string;
      allFrames: boolean;
    }>;
    assert.ok(
      scripts.some(
        s => s.id === crossHook.structured?.data?.id && s.allFrames === true,
      ),
    );

    await callTool('navigate_page', {url: `${baseUrl}/oopif-host`});
    // Wait for cross-origin OOPIF to attach
    let oopifFrameIdx: number | undefined;
    for (let i = 0; i < 30; i++) {
      const framesRes = await callTool('list_frames', {});
      const frames = (framesRes.structured?.data?.frames ?? []) as Array<{
        frameIdx: number;
        url: string;
      }>;
      const found = frames.find(
        f => f.frameIdx !== 0 && f.url.endsWith('/oopif'),
      );
      if (found) {
        oopifFrameIdx = found.frameIdx;
        break;
      }
      await new Promise(r => setTimeout(r, 50));
    }
    assert.ok(oopifFrameIdx !== undefined, 'cross-origin OOPIF must attach');

    // Main frame ran both scripts exactly once and has zero Patchright route <script class=...> injections
    const mainCheck = await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => ({ mainOnly: window.__mainOnly || 0, allFrames: window.__allFramesHook || 0, routeScripts: document.querySelectorAll("script[class]").length })',
    });
    assert.deepEqual(mainCheck.structured?.data?.value, {
      mainOnly: 1,
      allFrames: 1,
      routeScripts: 0,
    });

    // Cross-origin OOPIF ran allFrames=true exactly once and did NOT receive allFrames=false
    await callTool('select_frame', {frameIdx: oopifFrameIdx});
    const oopifCheck = await callTool('evaluate_script', {
      mainWorld: true,
      function:
        '() => ({ mainOnly: window.__mainOnly || 0, allFrames: window.__allFramesHook || 0, oopifScript: window.__oopifScript || 0 })',
    });
    assert.deepEqual(oopifCheck.structured?.data?.value, {
      mainOnly: 0,
      allFrames: 1,
      oopifScript: 42,
    });

    // Cleanup via remove_init_script(all=true) stops execution in both main frame and OOPIF
    await callTool('select_frame', {frameIdx: 0});
    const removedAll = await callTool('remove_init_script', {all: true});
    assert.equal(removedAll.structured?.ok, true, removedAll.text);
    assert.equal(removedAll.structured?.data?.remainingCount, 0);

    await callTool('navigate_page', {url: `${baseUrl}/oopif-host`});
    let oopifAfterIdx: number | undefined;
    for (let i = 0; i < 30; i++) {
      const framesAfter = await callTool('list_frames', {});
      const found = (
        (framesAfter.structured?.data?.frames ?? []) as Array<{
          frameIdx: number;
          url: string;
        }>
      ).find(f => f.frameIdx !== 0 && f.url.endsWith('/oopif'));
      if (found) {
        oopifAfterIdx = found.frameIdx;
        break;
      }
      await new Promise(r => setTimeout(r, 50));
    }
    assert.ok(oopifAfterIdx !== undefined);
    await callTool('select_frame', {frameIdx: oopifAfterIdx});
    const oopifCleared = await callTool('evaluate_script', {
      mainWorld: true,
      function: '() => window.__allFramesHook || 0',
    });
    assert.equal(oopifCleared.structured?.data?.value, 0);
    await callTool('select_frame', {frameIdx: 0});
  });

  await test('click_element(selector) pierces Closed Shadow DOM inside same-origin child iframe', async () => {
    await callTool('navigate_page', {url: `${baseUrl}/closed-shadow-host`});
    let childFrameIdx: number | undefined;
    for (let i = 0; i < 30; i++) {
      const framesRes = await callTool('list_frames', {});
      const child = (
        (framesRes.structured?.data?.frames ?? []) as Array<{
          frameIdx: number;
          url: string;
        }>
      ).find(f => f.url.includes('/closed-shadow-frame'));
      if (child) {
        childFrameIdx = child.frameIdx;
        break;
      }
      await new Promise(r => setTimeout(r, 50));
    }
    assert.ok(
      childFrameIdx !== undefined,
      'same-origin child iframe must exist',
    );

    await callTool('select_frame', {frameIdx: childFrameIdx});
    const clicked = await callTool('click_element', {
      selector: 'input[type="checkbox"]',
    });
    assert.equal(clicked.structured?.ok, true, clicked.text);

    const state = await callTool('evaluate_script', {
      mainWorld: true,
      function: '() => window.__frameClosedClick',
    });
    assert.deepEqual(state.structured?.data?.value, {
      isTrusted: true,
      checked: true,
    });
    await callTool('select_frame', {frameIdx: 0});
  });

  await test('get_network_request retains response body across instant form.submit() navigation', async () => {
    await callTool('clear_network_requests', {});
    await callTool('navigate_page', {url: `${baseUrl}/instant-nav`});

    // Trigger fetch('/instant-nav-body').then(() => form.submit())
    await callTool('evaluate_script', {
      mainWorld: true,
      function: '() => { window.__triggerInstantNav(); return true; }',
    });

    // Wait for post-navigation page to finish loading
    let landed = false;
    for (let i = 0; i < 40; i++) {
      const check = await callTool('evaluate_script', {
        mainWorld: true,
        function: '() => location.pathname',
      });
      if (check.structured?.data?.value === '/instant-nav-after') {
        landed = true;
        break;
      }
      await new Promise(r => setTimeout(r, 50));
    }
    assert.equal(landed, true, 'page must navigate to /instant-nav-after');

    const listed = await callTool('list_network_requests', {
      urlFilter: '/instant-nav-body',
    });
    const reqs = (listed.structured?.data?.requests ?? []) as Array<{
      reqid: number;
      url: string;
    }>;
    assert.ok(reqs.length >= 1, 'instant-nav-body request must be captured');

    const targetReqid = reqs[reqs.length - 1].reqid;
    const detail = await callTool('get_network_request', {
      reqid: targetReqid,
    });
    assert.equal(detail.structured?.ok, true, detail.text);
    const reqDetail = detail.structured?.data?.request as
      | {responseBody?: string}
      | undefined;
    assert.match(reqDetail?.responseBody ?? '', /INSTANT_NAV_BODY_Z{20}/);
    assert.match(detail.text, /INSTANT_NAV_BODY_Z{20}/);

    // Also verify exact byte-for-byte export via save_network_request
    const savedBodyPath = path.join(tmpOutDir, 'instant-nav-body.txt');
    const saved = await callTool('save_network_request', {
      reqid: targetReqid,
      filePath: savedBodyPath,
      part: 'responseBody',
      confirmOverwrite: true,
    });
    assert.equal(saved.structured?.ok, true, saved.text);
    const diskBody = await fs.readFile(savedBodyPath, 'utf8');
    assert.equal(diskBody, 'INSTANT_NAV_BODY_' + 'Z'.repeat(4096));
  });

  await test('async evaluate_script hitting a breakpoint returns paused without deadlocking mutex, and close_page / close_browser manage session lifecycle', async () => {
    await callTool('navigate_page', {url: `${baseUrl}/b`});
    await callTool('evaluate_script', {
      mainWorld: true,
      function: `() => {
        const s = document.createElement('script');
        s.textContent = 'function __deadlockProbe(v) { return v + 1; } document.addEventListener("probe-evt", () => __deadlockProbe(7)); //# sourceURL=deadlock-probe.js';
        document.head.appendChild(s);
        return true;
      }`,
    });

    const bp = await callTool('set_breakpoint', {
      text: 'function __deadlockProbe(v)',
      urlFilter: 'deadlock-probe.js',
    });
    assert.equal(bp.structured?.ok, true, bp.text);
    const bpId = (bp.structured?.data?.breakpointId as string) ?? '';
    assert.ok(bpId.length > 0);

    const evalRes = await callTool('evaluate_script', {
      mainWorld: true,
      function: `async () => {
        document.dispatchEvent(new Event('probe-evt'));
        await new Promise(r => setTimeout(r, 50));
        window.__resumedCompleted = true;
        return 'done';
      }`,
    });
    assert.equal(evalRes.structured?.ok, true, evalRes.text);
    assert.deepEqual(evalRes.structured?.data, {
      resultType: 'paused',
      paused: true,
    });

    const pausedInfo = await callTool('get_paused_info', {
      includeScopes: false,
    });
    assert.equal(pausedInfo.structured?.ok, true, pausedInfo.text);
    assert.equal(pausedInfo.structured?.data?.paused, true);

    await callTool('remove_breakpoint', {
      action: 'remove',
      breakpointId: bpId,
    });
    const resumed = await callTool('pause_or_resume', {action: 'resume'});
    assert.equal(resumed.structured?.ok, true, resumed.text);

    // Poll until the resumed async timer finishes cleanly (avoids CI runner jitter).
    let resumedDone = false;
    for (let i = 0; i < 40; i++) {
      const check = await callTool('evaluate_script', {
        mainWorld: true,
        function: '() => Boolean(window.__resumedCompleted)',
      });
      if (check.structured?.data?.value === true) {
        resumedDone = true;
        break;
      }
      await new Promise(r => setTimeout(r, 50));
    }
    assert.equal(resumedDone, true);

    // Open a second tab, close it with close_page, then shut down with close_browser and verify lazy relaunch.
    const opened = await callTool('new_page', {url: `${baseUrl}/a`});
    assert.equal(opened.structured?.ok, true, opened.text);
    const pagesBefore = (opened.structured?.data?.pages ?? []) as Array<{
      pageIdx: number;
    }>;
    assert.ok(pagesBefore.length >= 2);

    const closedTab = await callTool('close_page', {});
    assert.equal(closedTab.structured?.ok, true, closedTab.text);

    const closedBrowser = await callTool('close_browser', {});
    assert.equal(closedBrowser.structured?.ok, true, closedBrowser.text);
    assert.equal(closedBrowser.structured?.data?.closed, true);

    const closedAgain = await callTool('close_browser', {});
    assert.equal(closedAgain.structured?.ok, true, closedAgain.text);
    assert.deepEqual(closedAgain.structured?.data, {
      closed: false,
      mode: 'none',
    });

    // Subsequent tool calls transparently launch a fresh browser session.
    const relaunched = await callTool('new_page', {url: `${baseUrl}/a`});
    assert.equal(relaunched.structured?.ok, true, relaunched.text);
  });
});
