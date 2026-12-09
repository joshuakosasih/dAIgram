#!/usr/bin/env node
// The MCP server over HTTP: each URL works on its own canvas, and a website cannot reach it.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort } from './lib/free-port.mjs';

const serverPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'server.js');
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const child = spawn('node', [serverPath], {
  env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', EXPRESS_SERVER_URL: base, ENABLE_CANVAS_SYNC: 'true' },
  stdio: 'ignore',
});

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 3).join('\n     ')}`);
  }
}

const json = (path, method, body, headers = {}) => fetch(`${base}${path}`, {
  method,
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
  body: body === undefined ? undefined : JSON.stringify(body),
});
// The reply is one server-sent event.
const rpc = async (path, method, params, headers) => {
  const res = await json(path, 'POST', { jsonrpc: '2.0', id: 1, method, params }, headers);
  const text = await res.text();
  const data = text.split('\n').find(line => line.startsWith('data: '));
  return { status: res.status, body: data ? JSON.parse(data.slice(6)) : null };
};
const ids = async prefix => (await (await fetch(`${base}${prefix}/api/elements`)).json()).elements.map(e => e.id);

try {
  const deadline = Date.now() + 20000;
  for (;;) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('the server did not start');
    await new Promise(r => setTimeout(r, 100));
  }
  const other = (await (await json('/api/canvases', 'POST', { name: 'Http mcp' })).json()).canvas.id;

  await check('/mcp lists the tools', async () => {
    const { status, body } = await rpc('/mcp', 'tools/list', {});
    assert.equal(status, 200);
    assert.ok(body.result.tools.some(t => t.name === 'create_element'));
  });

  await check('a tool call draws on the canvas of the URL and on no other', async () => {
    const call = (path, id) => rpc(path, 'tools/call', { name: 'create_element', arguments: { id, type: 'rectangle', x: 0, y: 0, width: 40, height: 40 } });
    assert.equal((await call(`/c/${other}/mcp`, 'on-other')).body.result.isError ?? false, false);
    assert.equal((await call('/mcp', 'on-main')).body.result.isError ?? false, false);
    assert.deepEqual(await ids(`/c/${other}`), ['on-other']);
    assert.deepEqual(await ids(''), ['on-main']);
  });

  await check('concurrent calls on different canvases do not mix', async () => {
    const call = (path, id) => rpc(path, 'tools/call', { name: 'create_element', arguments: { id, type: 'rectangle', x: 0, y: 0, width: 10, height: 10 } });
    const jobs = [];
    for (let i = 0; i < 20; i++) jobs.push(call(`/c/${other}/mcp`, `cx-o${i}`), call('/mcp', `cx-m${i}`));
    await Promise.all(jobs);
    const onOther = (await ids(`/c/${other}`)).filter(id => id.startsWith('cx-o')).length;
    const onMain = (await ids('')).filter(id => id.startsWith('cx-m')).length;
    assert.deepEqual([onOther, onMain], [20, 20]);
    assert.ok((await ids(`/c/${other}`)).every(id => !id.startsWith('cx-m')));
    assert.ok((await ids('')).every(id => !id.startsWith('cx-o')));
  });

  await check('GET and an empty body are refused, not served', async () => {
    assert.equal((await fetch(`${base}/mcp`, { headers: { accept: 'text/event-stream' } })).status, 405);
    assert.equal((await json('/mcp', 'POST')).status, 400);
  });

  await check('an unknown canvas is a 404', async () => {
    assert.equal((await json('/c/nope/mcp', 'POST', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 404);
  });

  await check('a request from another website is refused', async () => {
    const res = await rpc('/mcp', 'tools/list', {}, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' });
    assert.equal(res.status, 403);
  });

  await check('a body that is not JSON is refused', async () => {
    const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'text/plain', accept: 'application/json, text/event-stream' }, body: 'x' });
    assert.ok(res.status >= 400 && res.status < 500, `status ${res.status}`);
  });
} finally {
  child.kill('SIGTERM');
}
process.exit(failed ? 1 : 0);
