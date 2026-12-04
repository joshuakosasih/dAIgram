#!/usr/bin/env node
// AI HTTP/SSE endpoint checks against a real canvas server and a mock model, loopback only.
// Run after `npm run build:server`: node scripts/check-ai-api.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mockModel } from './lib/mock-model.mjs';

const failures = [];
async function check(name, fn) {
  try { await fn(); process.stdout.write(`ok   ${name}\n`); }
  catch (error) { failures.push(name); process.stdout.write(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 14).join('\n     ') ?? error.message}\n`); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise(resolve => { const p = net.createServer().listen(0, '127.0.0.1', () => { const n = p.address().port; p.close(() => resolve(n)); }); });

async function startServer(env) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['dist/server.js'], { env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: String(port), LOG_LEVEL: 'error', EXPRESS_SERVER_URL: base, ...env }, stdio: 'ignore' });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ } await sleep(200); }
  return { base, stop: () => child.kill('SIGTERM') };
}
const post = (base, path, body, headers = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const events = async (base, id) => {
  const response = await fetch(`${base}/api/ai/runs/${id}/events`);
  assert.equal(response.status, 200);
  const out = [];
  for (const line of (await response.text()).split('\n')) if (line.startsWith('data:')) out.push(JSON.parse(line.slice(5)));
  return out;
};

const KEY = 'sk-test-secret-123';
const box = { id: 'ai1', type: 'rectangle', x: 10, y: 10, width: 100, height: 50 };

await check('status says what is missing when unconfigured, and a run is refused', async () => {
  const off = await startServer({});
  try {
    const status = await (await fetch(`${off.base}/api/ai/status`)).json();
    assert.equal(status.enabled, false);
    assert.match(status.reason, /AI_PROVIDER/);
    const run = await post(off.base, '/api/ai/runs', { message: 'hi' });
    assert.equal(run.status, 503);
  } finally { off.stop(); }
});

const mock = await mockModel('openai', (n, body) => {
  const last = body.messages.at(-1);
  if (last.content === 'slow') return { delay: 3000, text: 'late' };
  if (last.content === 'scoped') return last.role === 'user' ? { tool: { name: 'batch_create_elements', input: { elements: [{ id: 'sc1', type: 'rectangle', x: 10, y: 10, width: 40, height: 40 }] } } } : { text: 'scoped done' };
  if (last.content === 'boom') return { status: 429, body: JSON.stringify({ error: 'no balance' }) };
  if (String(last.content).endsWith(' draw')) return { tool: { name: 'batch_create_elements', input: { elements: [{ id: 'lg1', type: 'rectangle', x: 1, y: 1, width: 10, height: 10 }] } } };
  if (last.content === 'draw') return { delay: 300, tool: { name: 'batch_create_elements', input: { elements: [box] } } };
  return { text: 'Added a box.' };
});
const on = await startServer({ AI_PROVIDER: 'openai-compatible', AI_BASE_URL: mock.url, AI_MODEL: 'test-model', AI_API_KEY: KEY });

await check('status reports the provider and model, never the key', async () => {
  const response = await fetch(`${on.base}/api/ai/status`);
  const text = await response.text();
  assert.deepEqual(JSON.parse(text), { enabled: true, provider: 'openai-compatible', model: 'test-model', source: 'server', busy: false });
  assert.ok(!text.includes(KEY));
});

const OWN_KEY = 'sk-own-key-456';
const own = await mockModel('openai', (n, body) => body.messages.at(-1).content === 'leak' ? { status: 401, body: JSON.stringify({ error: `bad key ${OWN_KEY}` }) } : { text: 'On your model.' });
const ownHeaders = (extra = {}) => ({ 'x-ai-provider': 'openai-compatible', 'x-ai-base-url': own.url, 'x-ai-model': 'my-model', 'x-ai-key': OWN_KEY, ...extra });

await check('a request can bring its own model and key: the run uses them, the server\'s are untouched, the key goes nowhere else', async () => {
  const serverCalls = mock.seen.length;
  const status = await (await fetch(`${on.base}/api/ai/status`, { headers: ownHeaders() })).json();
  assert.deepEqual(status, { enabled: true, provider: 'openai-compatible', model: 'my-model', source: 'request', busy: false });
  const { runId } = await (await post(on.base, '/api/ai/runs', { message: 'hello' }, ownHeaders())).json();
  const seen = await events(on.base, runId);
  assert.equal(seen.at(-1).type, 'done');
  assert.equal(mock.seen.length, serverCalls, 'the server\'s model was not called');
  const sent = own.seen.at(-1);
  assert.equal(sent.headers.authorization, `Bearer ${OWN_KEY}`);
  assert.equal(sent.body.model, 'my-model');
  assert.ok(!JSON.stringify(seen).includes(OWN_KEY) && !JSON.stringify(status).includes(OWN_KEY));
});

await check('an incomplete or invalid set of AI headers is refused, never run on the server\'s model', async () => {
  const serverCalls = mock.seen.length;
  for (const bad of [{ 'x-ai-model': '' }, { 'x-ai-provider': 'other' }, { 'x-ai-base-url': 'file:///etc/passwd' }, { 'x-ai-base-url': '' }, { 'x-ai-key': 'k'.repeat(501) }]) {
    assert.equal((await post(on.base, '/api/ai/runs', { message: 'hello' }, ownHeaders(bad))).status, 400, JSON.stringify(bad));
    assert.equal((await fetch(`${on.base}/api/ai/status`, { headers: ownHeaders(bad) })).status, 400);
  }
  assert.equal(mock.seen.length, serverCalls);
});

await check('an upstream error that quotes the request\'s key is redacted', async () => {
  const { runId } = await (await post(on.base, '/api/ai/runs', { message: 'leak' }, ownHeaders())).json();
  const seen = await events(on.base, runId);
  assert.equal(seen.at(-1).type, 'error');
  assert.ok(!JSON.stringify(seen).includes(OWN_KEY));
});

await check('a repeated AI header is refused, not joined', async () => {
  assert.equal((await post(on.base, '/api/ai/runs', { message: 'hello' }, ownHeaders({ 'x-ai-key': 'a, b' }))).status, 400);
});

await check('AI_REQUEST_HOSTS limits where a request\'s model may live; "none" allows no request model', async () => {
  const limited = await startServer({ AI_REQUEST_HOSTS: 'api.example.com' });
  const closed = await startServer({ AI_REQUEST_HOSTS: 'none' });
  try {
    const status = (server, headers) => fetch(`${server.base}/api/ai/status`, { headers }).then(r => r.status);
    const at = url => ownHeaders({ 'x-ai-base-url': url });
    assert.equal(await status(limited, at('https://api.example.com/v1')), 200);
    for (const bad of [own.url, 'https://evil.example/v1', 'http://api.example.com/v1', 'https://api.example.com@evil.example/v1', 'https://user:pw@api.example.com/v1', 'https://169.254.169.254/v1']) {
      assert.equal(await status(limited, at(bad)), 400, bad);
    }
    assert.equal(await status(limited, { 'x-ai-provider': 'anthropic', 'x-ai-model': 'm', 'x-ai-key': 'k' }), 400, 'anthropic\'s default host is not in the list');
    assert.equal(await status(closed, at('https://api.example.com/v1')), 400);
    assert.equal(await post(limited.base, '/api/ai/runs', { message: 'hello' }, at(own.url)).then(r => r.status), 400);
  } finally { limited.stop(); closed.stop(); }
});

await check('a server with no model configured runs on the request\'s own', async () => {
  const bare = await startServer({});
  try {
    const { runId } = await (await post(bare.base, '/api/ai/runs', { message: 'hello' }, ownHeaders())).json();
    assert.equal((await events(bare.base, runId)).at(-1).type, 'done');
    assert.equal((await fetch(`${bare.base}/api/ai/status`).then(r => r.json())).enabled, false);
  } finally { bare.stop(); }
});

await check('a run streams its events, draws on the canvas, and a late subscriber replays them', async () => {
  const started = await post(on.base, '/api/ai/runs', { message: 'draw' });
  assert.equal(started.status, 202);
  const { runId } = await started.json();
  const live = await events(on.base, runId);
  assert.deepEqual(live.map(e => e.type), ['tool', 'text', 'done']);
  assert.deepEqual(live[0], { type: 'tool', name: 'batch_create_elements', isError: false });
  assert.equal(live[1].text, 'Added a box.', 'text deltas arrive merged');
  const elements = (await (await fetch(`${on.base}/api/elements`)).json()).elements;
  assert.ok(elements.some(e => e.id === 'ai1'), 'the shape is on the canvas');
  assert.deepEqual(await events(on.base, runId), live, 'replay after the run finished');
  assert.ok(!JSON.stringify(live).includes(KEY));
});

await check('run ids are random, and the stream is not buffered by a reverse proxy', async () => {
  const { runId } = await (await post(on.base, '/api/ai/runs', { message: 'hello' })).json();
  assert.match(runId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const response = await fetch(`${on.base}/api/ai/runs/${runId}/events`);
  assert.equal(response.headers.get('x-accel-buffering'), 'no');
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  await response.text();
});

await check('a run with a frame is held to it: the prompt names it, other frames are hidden, shapes land inside it', async () => {
  await fetch(`${on.base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: [{ id: 'fa', type: 'frame', name: 'Alpha', x: 500, y: 0, width: 800, height: 500 }] }) });
  const before = mock.seen.length;
  const { runId } = await (await post(on.base, '/api/ai/runs', { message: 'scoped', frame: 'Alpha' })).json();
  const seen = await events(on.base, runId);
  assert.equal(seen.at(-1).type, 'done');
  const request = mock.seen[before].body;
  assert.match(request.messages[0].content, /Alpha/);
  assert.ok(!request.tools.some(t => t.function.name === 'list_frames'), 'other frames are not listed');
  const made = (await (await fetch(`${on.base}/api/elements`)).json()).elements.find(e => e.id === 'sc1');
  assert.deepEqual([made.frameId, made.x], ['fa', 510], 'created inside Alpha, positioned relative to it');
});

await check('earlier turns of a chat reach the model as plain text, and bad history is refused', async () => {
  const before = mock.seen.length;
  const history = [{ role: 'user', text: 'make a box' }, { role: 'assistant', text: 'Added a box.' }];
  const { runId } = await (await post(on.base, '/api/ai/runs', { message: 'hello', history })).json();
  await events(on.base, runId);
  const sent = mock.seen[before].body.messages.slice(1).map(m => [m.role, m.content]);
  assert.deepEqual(sent, [['user', 'make a box'], ['assistant', 'Added a box.'], ['user', 'hello']]);
  for (const bad of ['x', [{ role: 'user', text: 'a' }], [{ role: 'user', text: 'a' }, { role: 'user', text: 'b' }], [{ role: 'assistant', text: 'a' }], [{ role: 'system', text: 'hi' }], [{ role: 'user', text: '' }], Array.from({ length: 42 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: 'a' })), [{ role: 'user', text: 'x'.repeat(4001) }], Array.from({ length: 11 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: 'z'.repeat(4000) }))]) {
    assert.equal((await post(on.base, '/api/ai/runs', { message: 'hi', history: bad })).status, 400);
  }
});

await check('a second run while one is active is refused', async () => {
  const first = await post(on.base, '/api/ai/runs', { message: 'slow' });
  const { runId } = await first.json();
  assert.equal((await fetch(`${on.base}/api/ai/status`).then(r => r.json())).busy, true);
  const second = await post(on.base, '/api/ai/runs', { message: 'again' });
  assert.equal(second.status, 409);
  assert.equal((await second.json()).runId, runId);
  await post(on.base, `/api/ai/runs/${runId}/stop`, {});
  await events(on.base, runId);
});

await check('Stop ends a run that is waiting on the model, quickly and without an error', async () => {
  const { runId } = await (await post(on.base, '/api/ai/runs', { message: 'slow' })).json();
  await sleep(200);
  const began = Date.now();
  assert.deepEqual(await (await post(on.base, `/api/ai/runs/${runId}/stop`, {})).json(), { stopped: true });
  const seen = await events(on.base, runId);
  assert.ok(Date.now() - began < 2000, 'the stream ended well before the model answered');
  assert.equal(seen.at(-1).type, 'done');
  assert.equal(seen.at(-1).stopped, true);
  assert.ok(!seen.some(e => e.type === 'error'));
  assert.equal((await fetch(`${on.base}/api/ai/status`).then(r => r.json())).busy, false);
});

await check('bad requests and unknown runs are rejected', async () => {
  assert.equal((await post(on.base, '/api/ai/runs', {})).status, 400);
  assert.equal((await post(on.base, '/api/ai/runs', { message: '   ' })).status, 400);
  assert.equal((await post(on.base, '/api/ai/runs', { message: 'x'.repeat(4001) })).status, 400);
  assert.equal((await post(on.base, '/api/ai/runs', { message: 'hi', frame: 5 })).status, 400);
  const missing = await post(on.base, '/api/ai/runs', { message: 'hi', frame: 'Nope' });
  assert.equal(missing.status, 400);
  assert.match((await missing.json()).error, /No frame "Nope"/);
  assert.equal((await fetch(`${on.base}/api/ai/runs/nope/events`)).status, 404);
  assert.equal((await post(on.base, '/api/ai/runs/nope/stop', {})).status, 404);
});

await check('the cross-site guard covers the AI endpoints', async () => {
  const response = await post(on.base, '/api/ai/runs', { message: 'hi' }, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' });
  assert.equal(response.status, 403);
});

await check('canvases run the AI independently: own busy state, own drawing, and a run belongs to its canvas', async () => {
  await post(on.base, '/api/canvases', { name: 'second' });
  await fetch(`${on.base}/api/elements/clear`, { method: 'DELETE' });
  const slow = await (await post(on.base, '/api/ai/runs', { message: 'slow' })).json();
  assert.equal((await post(on.base, '/api/ai/runs', { message: 'again' })).status, 409, 'main is busy');
  assert.equal((await (await fetch(`${on.base}/c/second/api/ai/status`)).json()).busy, false);
  assert.equal((await (await fetch(`${on.base}/api/ai/status`)).json()).busy, true);

  const started = await post(on.base, '/c/second/api/ai/runs', { message: 'draw' });
  assert.equal(started.status, 202, 'another canvas can run meanwhile');
  const { runId } = await started.json();
  const text = await (await fetch(`${on.base}/c/second/api/ai/runs/${runId}/events`)).text();
  assert.match(text, /"type":"done"/);
  const ids = async prefix => (await (await fetch(`${on.base}${prefix}/api/elements`)).json()).elements.map(e => e.id);
  assert.deepEqual(await ids('/c/second'), ['ai1'], 'the shape is on the canvas the run was for');
  assert.deepEqual(await ids(''), [], 'and not on main');

  assert.equal((await fetch(`${on.base}/api/ai/runs/${runId}/events`)).status, 404, 'main cannot follow it');
  assert.equal((await post(on.base, `/api/ai/runs/${runId}/stop`, {})).status, 404, 'or stop it');
  await events(on.base, slow.runId);
});

await check('a run is logged without its prompt or the key, and a failed run is logged as a warning', async () => {
  const logFile = join(tmpdir(), `ai-api-log-${process.pid}.log`);
  rmSync(logFile, { force: true });
  const logged = await startServer({ AI_PROVIDER: 'openai-compatible', AI_BASE_URL: mock.url, AI_MODEL: 'test-model', AI_API_KEY: KEY, LOG_LEVEL: 'info', LOG_FILE_PATH: logFile });
  try {
    const secret = 'my-secret-diagram-request';
    const { runId } = await (await post(logged.base, '/api/ai/runs', { message: secret + ' draw' })).json();
    await events(logged.base, runId);
    const failing = await (await post(logged.base, '/api/ai/runs', { message: 'boom' })).json();
    await events(logged.base, failing.runId);
    await sleep(400);
    const log = readFileSync(logFile, 'utf8');
    assert.match(log, /\[info\] \[ai [0-9a-f]{8}\] started: canvas=main model=test-model source=server frame=none/);
    assert.match(log, /\[ai [0-9a-f]{8}\] step 1: stop=tool_use, 5 output tokens/);
    assert.match(log, /\[ai [0-9a-f]{8}\] tool batch_create_elements ok/);
    assert.match(log, /\[warn\] \[ai [0-9a-f]{8}\] run failed: .*429/);
    assert.ok(!log.includes(secret) && !log.includes(KEY), 'neither the prompt nor the key is logged');
  } finally { logged.stop(); rmSync(logFile, { force: true }); }
});

mock.close(); own.close();
on.stop();
if (failures.length) { process.stdout.write(`\n${failures.length} failed\n`); process.exit(1); }
process.stdout.write('\nall ai api checks passed\n');
