#!/usr/bin/env node
// What an AI run may reach besides its own canvas, against a real canvas server and a mock model, loopback only.
// Run after `npm run build:server`: node scripts/check-ai-canvases.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canvasReach } from '../dist/ai/canvas-reach.js';
import { createToolkit } from '../dist/ai/tools.js';
import { mockModel } from './lib/mock-model.mjs';
import { freePort } from './lib/free-port.mjs';

const failures = [];
async function check(name, fn) {
  try { await fn(); process.stdout.write(`ok   ${name}\n`); }
  catch (error) { failures.push(name); process.stdout.write(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 14).join('\n     ') ?? error.message}\n`); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// The script for the run under way: tool calls in order, then a reply.
let calls = [];
const mock = await mockModel('openai', (n, body) => {
  if (body.messages.some(m => m.content === 'hold')) return { delay: 2000, text: 'ok' };
  const done = body.messages.filter(m => m.role === 'tool').length;
  return calls[done] ? { tool: { name: calls[done][0], input: calls[done][1] } } : { text: 'ok' };
});

const dirs = [];
const servers = [];
async function startServer(extra) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const data = mkdtempSync(join(tmpdir(), 'ai-canvases-'));
  dirs.push(data);
  const env = { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: String(port), LOG_LEVEL: 'error', EXPRESS_SERVER_URL: base, DAIGRAM_DATA_DIR: data, AI_PROVIDER: 'openai-compatible', AI_BASE_URL: mock.url, AI_MODEL: 'test-model', AI_API_KEY: 'sk-test', ...extra };
  servers.push(spawn(process.execPath, ['dist/server.js'], { env, stdio: 'ignore' }));
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ } await sleep(200); }

  const post = (path, body, headers = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const ids = {};
  for (const name of ['Here', 'Open', 'Readable', 'Private']) {
    ids[name] = (await (await post('/api/canvases', { name })).json()).canvas.id;
    await post(`/c/${ids[name]}/api/elements`, { id: `note-${ids[name]}`, type: 'text', x: 0, y: 0, text: `words of ${name}` });
  }
  const texts = async name => (await (await fetch(`${base}/c/${ids[name]}/api/elements`)).json()).elements.map(e => e.id);
  // Runs `script` on the canvas "Here"; returns what the model was offered and told, and the run's events.
  const ask = async (script, headers = {}, body = {}) => {
    calls = script;
    const before = mock.seen.length;
    const response = await post(`/c/${ids.Here}/api/ai/runs`, { message: 'go', ...body }, headers);
    if (response.status !== 202) return { status: response.status, error: (await response.json()).error };
    const { runId } = await response.json();
    const stream = await (await fetch(`${base}/c/${ids.Here}/api/ai/runs/${runId}/events`)).text();
    const events = stream.split('\n').filter(l => l.startsWith('data:')).map(l => JSON.parse(l.slice(5)));
    const sent = mock.seen.slice(before);
    return {
      status: 202, events,
      tools: sent[0].body.tools.map(t => t.function),
      system: sent[0].body.messages[0].content,
      results: sent.at(-1).body.messages.filter(m => m.role === 'tool').map(m => m.content)
    };
  };
  return { base, ids, ask, texts, post };
}

const box = id => ({ id, type: 'rectangle', x: 10, y: 10, width: 40, height: 40 });
const offered = run => run.tools.some(t => t.name === 'list_canvases' || t.parameters.properties?.canvas);

const closed = await startServer({});
await check('unless the server is told otherwise a run has its own canvas only, and a call for another is refused, not run here', async () => {
  const run = await closed.ask([['batch_create_elements', { canvas: closed.ids.Open, elements: [box('b1')] }], ['describe_scene', { canvas: closed.ids.Open }]]);
  assert.ok(!offered(run));
  assert.match(run.results[0], /Only the current canvas/);
  assert.ok(!run.results[1].includes('words of Open'));
  assert.ok(!(await closed.texts('Open')).includes('b1') && !(await closed.texts('Here')).includes('b1'));
});
await check('and a request naming canvases is refused', async () => {
  const run = await closed.ask([], { 'x-ai-canvases': closed.ids.Open });
  assert.equal(run.status, 400);
  assert.match(run.error, /does not let a run reach other canvases/);
});

const named = await startServer({ AI_CANVASES: 'header' });
const header = () => ({ 'x-ai-canvases': `${named.ids.Open}, ${named.ids.Readable}:read, no-such-canvas` });
await check('with AI_CANVASES=header, a request that names none reaches none', async () => {
  assert.ok(!offered(await named.ask([])));
  assert.ok(!offered(await named.ask([], { 'x-ai-canvases': '' })));
});
await check('the canvases named are listed, read and drawn on; a read-only one is not changed, and one not named is out of reach', async () => {
  const { Open, Readable, Private, Here } = named.ids;
  const run = await named.ask([
    ['list_canvases', {}],
    ['describe_scene', { canvas: Readable }],
    ['batch_create_elements', { canvas: Open, elements: [box('drawn')] }],
    ['batch_create_elements', { canvas: Readable, elements: [box('refused')] }],
    ['delete_element', { canvas: Readable, id: `note-${Readable}` }],
    ['describe_scene', { canvas: Private }],
    ['batch_create_elements', { canvas: Private, elements: [box('refused')] }],
    ['describe_scene', { canvas: `../c/${Private}` }],
    ['batch_create_elements', { canvas: Here, elements: [box('home')] }]
  ], header());
  assert.ok(run.tools.some(t => t.name === 'list_canvases'));
  assert.ok(run.tools.find(t => t.name === 'describe_scene').parameters.properties.canvas);
  assert.match(run.system, /list_canvases/);
  assert.deepEqual(JSON.parse(run.results[0]).map(c => [c.id, c.access, !!c.current]).sort(), [[Here, 'read and draw', true], [Open, 'read and draw', false], [Readable, 'read', false]].sort());
  assert.match(run.results[1], /words of Readable/);
  for (const i of [3, 4]) assert.match(run.results[i], /can only be read/);
  for (const i of [5, 6, 7]) assert.match(run.results[i], /no canvas .* you can reach/);
  assert.ok((await named.texts('Open')).includes('drawn'));
  assert.ok((await named.texts('Here')).includes('home'));
  assert.deepEqual(await named.texts('Readable'), [`note-${Readable}`]);
  assert.deepEqual(await named.texts('Private'), [`note-${Private}`]);
  assert.deepEqual(run.events.filter(e => e.type === 'tool' && !e.isError && e.canvas).map(e => e.canvas), ['Readable', 'Open']);
  // Refused writes say which canvas they were for; a canvas out of reach is not named.
  assert.deepEqual(run.events.filter(e => e.type === 'tool' && e.isError).map(e => e.canvas), ['Readable', 'Readable', undefined, undefined, undefined]);
});
await check('a call that throws on another canvas is reported with that canvas\'s name', async () => {
  const run = await named.ask([['batch_create_elements', { canvas: named.ids.Open, elements: [box('drawn')] }]], header());
  assert.match(run.results[0], /already exists/);
  assert.deepEqual(run.events.filter(e => e.type === 'tool').map(e => [e.isError, e.canvas]), [[true, 'Open']]);
});
await check('a run limited to a frame gets no other canvas', async () => {
  await named.post(`/c/${named.ids.Here}/api/elements`, { id: 'f1', type: 'frame', x: 500, y: 500, width: 300, height: 300, name: 'Part' });
  const run = await named.ask([['describe_scene', { canvas: named.ids.Open }]], header(), { frame: 'Part' });
  assert.ok(!offered(run));
  assert.match(run.results[0], /Only the current canvas/);
});
await check('a list that cannot be read is refused', async () => {
  for (const value of ['../x', 'a:write', 'a:read:read', 'A B']) assert.equal((await named.ask([], { 'x-ai-canvases': value })).status, 400, value);
});
await check('a read-only request still cannot start a run', async () => {
  assert.equal((await named.ask([], { ...header(), 'x-daigram-read-only': '1' })).status, 403);
});

await check('only the starter adds to a run, and deleting a canvas it reaches does not stop them', async () => {
  const { Here, Open } = named.ids;
  const spare = (await (await named.post('/api/canvases', { name: 'Spare' })).json()).canvas.id;
  const reaching = { 'x-ai-canvases': `${Open}, ${spare}` };
  calls = [];
  const { runId, key } = await (await named.post(`/c/${Here}/api/ai/runs`, { message: 'hold' }, reaching)).json();
  const busy = await (await named.post(`/c/${Here}/api/ai/runs`, { message: 'mine' })).json();
  assert.deepEqual([busy.runId, busy.key], [runId, undefined]);
  const add = (body, headers = {}) => named.post(`/c/${Here}/api/ai/runs/${runId}/messages`, { message: 'also this', ...body }, headers).then(r => r.status);
  assert.equal(await add({}, reaching), 403);
  assert.equal(await add({ key: 'x'.repeat(key.length) }, reaching), 403);
  assert.equal(await add({ key }, { 'x-daigram-read-only': '1' }), 403);
  assert.equal((await fetch(`${named.base}/api/canvases/${spare}`, { method: 'DELETE' })).status, 200);
  assert.equal(await add({ key }), 202);
  await named.post(`/c/${Here}/api/ai/runs/${runId}/stop`, {});
});

const all = await startServer({ AI_CANVASES: 'all' });
await check('with AI_CANVASES=all every canvas is reachable, and the header narrows it', async () => {
  const wide = await all.ask([['list_canvases', {}]]);
  const listed = JSON.parse(wide.results[0]).map(c => c.id);
  for (const id of Object.values(all.ids)) assert.ok(listed.includes(id), id);
  const narrow = await all.ask([['list_canvases', {}]], { 'x-ai-canvases': `${all.ids.Open}:read` });
  assert.deepEqual(JSON.parse(narrow.results[0]).map(c => c.id).sort(), [all.ids.Here, all.ids.Open].sort());
});

await check('a long list of canvases is compact, starts with the current one and can be filtered by name', async () => {
  const canvases = [...Array.from({ length: 150 }, (_, i) => ({ id: `c${i}`, uid: `u${i}`, name: `Canvas number ${i}` })), { id: 'here', uid: 'h', name: 'Here' }];
  const toolkit = createToolkit(undefined, canvasReach({}, 'here', () => canvases, { AI_CANVASES: 'all' }));
  const all = (await toolkit.call('list_canvases', {})).text;
  assert.ok(all.length < 20000 && !all.includes('\n'), `${all.length} characters`);
  assert.equal(JSON.parse(all)[0].id, 'here');
  assert.equal(JSON.parse(all).length, 151);
  assert.deepEqual(JSON.parse((await toolkit.call('list_canvases', { name: 'NUMBER 14' })).text).map(c => c.id), ['here', 'c14', ...Array.from({ length: 10 }, (_, i) => `c14${i}`)]);
});

await check('named twice the narrower access holds, and a new canvas that takes a removed one\'s id is not reached', async () => {
  let canvases = [{ id: 'here', uid: '1', name: 'Here' }, { id: 'other', uid: '2', name: 'Other' }];
  const reach = canvasReach({ 'x-ai-canvases': 'other:read, other' }, 'here', () => canvases, { AI_CANVASES: 'header' });
  assert.equal(reach.others.get('other').write, false);
  canvases = [canvases[0], { id: 'other', uid: '3', name: 'Someone else\'s' }];
  const toolkit = createToolkit(undefined, reach);
  await assert.rejects(toolkit.call('describe_scene', { canvas: 'other' }), /you can reach/);
  assert.ok(!(await toolkit.call('list_canvases', {})).text.includes('Someone'));
});

servers.forEach(s => s.kill('SIGTERM'));
mock.close();
await sleep(500);
dirs.forEach(d => rmSync(d, { recursive: true, force: true }));
if (failures.length) { process.stdout.write(`\n${failures.length} failed\n`); process.exit(1); }
process.stdout.write('\nall ai canvas checks passed\n');
