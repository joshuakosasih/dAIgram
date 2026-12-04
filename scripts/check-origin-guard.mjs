#!/usr/bin/env node
// Cross-site guard checks — loopback only, no external network.
// Run after `npm run build:server`: node scripts/check-origin-guard.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import WebSocket from 'ws';

const failures = [];
async function check(name, fn) {
  try { await fn(); process.stdout.write(`ok   ${name}\n`); }
  catch (error) { failures.push(name); process.stdout.write(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 6).join('\n     ') ?? error.message}\n`); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const json = { 'content-type': 'application/json' };

const freePort = () => new Promise(resolve => {
  const probe = net.createServer().listen(0, '127.0.0.1', () => { const p = probe.address().port; probe.close(() => resolve(p)); });
});

async function startServer(env = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, ['dist/server.js'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: String(port), LOG_LEVEL: 'error', ...env }, stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* starting */ }
    await sleep(250);
  }
  // fetch cannot set Host or forged headers, so requests go through http.request
  const raw = (path, { method = 'GET', body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, res => {
      let text = '';
      res.on('data', d => { text += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text }));
    });
    req.on('error', reject);
    req.end(body);
  });
  const ws = (origin, host) => new Promise(resolve => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { ...(origin && { origin }), ...(host && { host }) } });
    let opened = false;
    let heard = false;
    let settled = false;
    const settle = () => { if (!settled) { settled = true; socket.close(); resolve({ opened, heard }); } };
    socket.on('message', () => { heard = true; settle(); }); // an accepted page connection is sent the scene at once
    socket.on('open', () => { opened = true; setTimeout(settle, 500); });
    socket.on('error', () => { if (!settled) { settled = true; resolve({ opened: false, heard: false }); } });
  });
  return { port, child, raw, ws, stop: () => child.kill() };
}

const local = await startServer();
const own = `http://127.0.0.1:${local.port}`;
const element = JSON.stringify({ type: 'text', x: 0, y: 0, text: 'planted' });

await check('websites cannot use the API: cross-site, foreign-origin and rebinding requests are refused', async () => {
  const attempts = [
    { origin: 'https://evil.example' },
    { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
    { 'sec-fetch-site': 'same-site' },
    { origin: 'null' },
    { host: 'evil.example', origin: 'http://evil.example' }, // a rebinding name pointing at 127.0.0.1
    { host: 'evil.example' },
  ];
  for (const forged of attempts) {
    for (const [method, path, body] of [['POST', '/api/elements', element], ['GET', '/api/elements'], ['POST', '/api/elements/sync', '{"elements":[]}'], ['DELETE', '/api/elements/clear'], ['GET', '/api/files'], ['OPTIONS', '/api/elements'], ['GET', '/c/nope/api/elements'], ['POST', '/c/main/api/elements', element], ['GET', '/api/canvases'], ['POST', '/api/canvases', '{"name":"planted"}'], ['POST', '/API/elements', element], ['DELETE', '/Api/canvases/main'], ['GET', '/c/nope/API/elements']]) {
      const res = await local.raw(path, { method, body, headers: { ...json, ...forged } });
      assert.equal(res.status, 403, `${method} ${path} with ${JSON.stringify(forged)}`);
    }
  }
  const scene = JSON.parse((await local.raw('/api/elements')).body);
  assert.equal(scene.elements.length, 0, 'nothing was planted');
});

await check('the canvas page and local clients are accepted', async () => {
  for (const headers of [{}, { origin: own }, { origin: own, 'sec-fetch-site': 'same-origin' }, { host: `localhost:${local.port}` }, { 'sec-fetch-site': 'none' }]) {
    assert.equal((await local.raw('/api/elements', { headers })).status, 200, JSON.stringify(headers));
  }
  const created = await local.raw('/api/elements', { method: 'POST', body: element, headers: { ...json, origin: own, 'sec-fetch-site': 'same-origin' } });
  assert.equal(created.status, 200);
  assert.equal(JSON.parse(created.body).success, true);
});

await check('the page, its assets and /health still load from a cross-site navigation', async () => {
  for (const path of ['/', '/health']) {
    const res = await local.raw(path, { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' } });
    assert.equal(res.status, 200, path);
  }
});

await check('a WebSocket from another site or a rebinding name is refused; the canvas page and the CLI connect', async () => {
  assert.equal((await local.ws('https://evil.example')).opened, false);
  assert.equal((await local.ws(null, 'evil.example')).opened, false);
  assert.equal((await local.ws('null')).opened, false);
  const page = await local.ws(own);
  assert.deepEqual(page, { opened: true, heard: true });
  assert.equal((await local.ws(null)).opened, true);
});

local.stop();

const listed = await startServer({ ALLOWED_ORIGINS: 'https://tool.example, http://localhost:5173/' });
await check('ALLOWED_ORIGINS admits exactly the listed origins, with CORS headers', async () => {
  for (const origin of ['https://tool.example', 'http://localhost:5173']) {
    const res = await listed.raw('/api/elements', { headers: { origin, 'sec-fetch-site': 'cross-site' } });
    assert.equal(res.status, 200, origin);
    assert.equal(res.headers['access-control-allow-origin'], origin);
  }
  const other = await listed.raw('/api/elements', { headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } });
  assert.equal(other.status, 403);
  assert.equal(other.headers['access-control-allow-origin'], undefined);
  assert.equal((await listed.ws('https://tool.example')).opened, true);
  assert.equal((await listed.ws('https://evil.example')).opened, false);
});
listed.stop();

for (const value of ['*', '']) {
  const server = await startServer({ ALLOWED_ORIGINS: value });
  await check(`ALLOWED_ORIGINS=${JSON.stringify(value)} is not a wildcard`, async () => {
    const res = await server.raw('/api/elements', { headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } });
    assert.equal(res.status, 403);
    assert.equal(res.headers['access-control-allow-origin'], undefined);
    assert.equal((await server.ws('https://evil.example')).opened, false);
  });
  server.stop();
}

const open = await startServer({ HOST: '0.0.0.0' });
await check('on a non-loopback bind a public Host name is fine but cross-site is still refused', async () => {
  const site = { host: 'draw.example.com', origin: 'https://draw.example.com', 'sec-fetch-site': 'same-origin' };
  assert.equal((await open.raw('/api/elements', { headers: site })).status, 200);
  assert.equal((await open.raw('/api/elements', { headers: { ...site, origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } })).status, 403);
});
open.stop();

if (failures.length) {
  process.stdout.write(`\n${failures.length} failed\n`);
  process.exit(1);
}
process.stdout.write('\nall guard checks passed\n');
