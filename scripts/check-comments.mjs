#!/usr/bin/env node
// Comment API checks — loopback only, no external network.
// Run after `npm run build:server`: node scripts/check-comments.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { freePort } from './lib/free-port.mjs';

const failures = [];
async function check(name, fn) {
  try { await fn(); process.stdout.write(`ok   ${name}\n`); }
  catch (error) { failures.push(name); process.stdout.write(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 6).join('\n     ') ?? error.message}\n`); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function startServer(env = {}, port) {
  port ??= await freePort();
  const child = spawn(process.execPath, ['dist/server.js'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: String(port), LOG_LEVEL: 'error', ...env }, stdio: 'ignore',
  });
  const exited = new Promise(resolve => child.on('exit', resolve));
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* starting */ }
    await sleep(250);
  }
  const base = `http://127.0.0.1:${port}`;
  const call = async (path, method = 'GET', body, headers = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return { port, base, call, stop: async () => { child.kill('SIGTERM'); await exited; } };
}

const server = await startServer();
const { call } = server;
const element = (await call('/api/elements', 'POST', { type: 'rectangle', x: 100, y: 200, width: 160, height: 80 })).body.element;

await check('a comment on an element stores the offset and follows the element', async () => {
  const { status, body } = await call('/api/comments', 'POST', { text: 'Make this wider', x: 120, y: 230, anchorElementId: element.id });
  assert.equal(status, 200);
  const c = body.comment;
  assert.equal(c.status, 'open');
  assert.deepEqual([c.anchorElementId, c.dx, c.dy, c.x, c.y], [element.id, 20, 30, 120, 230]);
  assert.deepEqual(c.messages.map(m => [m.from, m.text]), [['user', 'Make this wider']]);
});

await check('an element comment without coordinates goes to its top-right corner', async () => {
  const { body } = await call('/api/comments', 'POST', { text: 'Rename?', anchorElementId: element.id, from: 'agent' });
  assert.deepEqual([body.comment.x, body.comment.y], [260, 200]);
  assert.equal(body.comment.messages[0].from, 'agent');
});

await check('a comment on empty canvas needs coordinates and has no anchor', async () => {
  assert.equal((await call('/api/comments', 'POST', { text: 'here' })).status, 400);
  const { body } = await call('/api/comments', 'POST', { text: 'here', x: 5, y: 6 });
  assert.equal('anchorElementId' in body.comment, false);
});

await check('a comment keeps its number when another is deleted, and a new one never reuses a number in use', async () => {
  const make = async (text) => (await call('/api/comments', 'POST', { text, x: 1, y: 1 })).body.comment;
  const [a, b, c] = [await make('a'), await make('b'), await make('c')];
  assert.deepEqual([b.number - a.number, c.number - b.number], [1, 1]);
  await call(`/api/comments/${b.id}`, 'DELETE');
  const d = await make('d');
  assert.equal(d.number, c.number + 1);
  const listed = (await call('/api/comments')).body.comments;
  assert.equal(listed.find(x => x.id === c.id).number, c.number, 'not renumbered');
  for (const x of [a, c, d]) await call(`/api/comments/${x.id}`, 'DELETE');
});

await check('create validates its input', async () => {
  for (const bad of [{}, { text: '  ', x: 1, y: 1 }, { text: 5, x: 1, y: 1 }, { text: 'x'.repeat(2001), x: 1, y: 1 }, { text: 'a', x: 1e8, y: 1 }, { text: 'a', x: 1e308, y: -1e308 }, { text: 'a', anchorElementId: null },
    { text: 'a', x: 'one', y: 1 }, { text: 'a', x: 1, y: 1, from: 'bot' }, { text: 'a', anchorElementId: 'missing' }, { text: 'a', x: null, y: 1 }]) {
    const res = await call('/api/comments', 'POST', bad);
    assert.equal(res.status, 400, JSON.stringify(bad).slice(0, 60));
    assert.equal(res.body.success, false);
  }
});

await check('messages, resolve with a note, reopen, list filter and delete', async () => {
  const { body: { comment } } = await call('/api/comments', 'POST', { text: 'question', x: 1, y: 1 });
  const id = comment.id;
  assert.equal((await call(`/api/comments/${id}/messages`, 'POST', { text: 'follow up' })).status, 200);
  assert.equal((await call(`/api/comments/${id}/messages`, 'POST', { text: '' })).status, 400);
  const resolved = (await call(`/api/comments/${id}/resolve`, 'POST', { note: 'Done: widened it' })).body.comment;
  assert.equal(resolved.status, 'resolved');
  assert.deepEqual(resolved.messages.map(m => m.from), ['user', 'user', 'agent']);
  assert.ok((await call('/api/comments?status=resolved')).body.comments.some(c => c.id === id));
  assert.ok(!(await call('/api/comments?status=open')).body.comments.some(c => c.id === id));
  assert.equal((await call('/api/comments?status=done')).status, 400);
  assert.equal((await call(`/api/comments/${id}/reopen`, 'POST')).body.comment.status, 'open');
  assert.equal((await call(`/api/comments/${id}`, 'DELETE')).status, 200);
  assert.equal((await call(`/api/comments/${id}`, 'DELETE')).status, 404);
  assert.equal((await call(`/api/comments/${id}/resolve`, 'POST')).status, 404);
});

await check('resolving without a note adds no message', async () => {
  const { body: { comment } } = await call('/api/comments', 'POST', { text: 'q', x: 1, y: 1 });
  assert.equal((await call(`/api/comments/${comment.id}/resolve`, 'POST', {})).body.comment.messages.length, 1);
});

const cli = (args) => new Promise(resolve => {
  const child = spawn(process.execPath, ['dist/bin.js', ...args], {
    env: { PATH: process.env.PATH, EXPRESS_SERVER_URL: server.base, DAIGRAM_NO_AUTOSTART: '1' },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', d => { stdout += d; });
  child.stderr.on('data', d => { stderr += d; });
  child.on('close', code => resolve({ code, stdout, stderr }));
});

await check('comment list tells the agent which element a pin is on, and follows it', async () => {
  const target = (await call('/api/elements', 'POST', { type: 'text', text: 'Login', x: 500, y: 500, width: 60, height: 20 })).body.element;
  const { body: { comment } } = await call('/api/comments', 'POST', { text: 'Add SSO', x: 510, y: 505, anchorElementId: target.id });
  const find = async (args) => JSON.parse((await cli(['comment', 'list', ...args])).stdout).find(c => c.id === comment.id);

  const listed = await find(['--open']);
  assert.deepEqual(listed.at, { x: 510, y: 505 });
  assert.deepEqual([listed.element.id, listed.element.type, listed.element.text], [target.id, 'text', 'Login']);
  assert.equal(listed.messages[0].text, 'Add SSO');

  await call(`/api/elements/${target.id}`, 'PUT', { x: 600, y: 700 });
  assert.deepEqual((await find([])).at, { x: 610, y: 705 });

  await call(`/api/elements/${target.id}`, 'DELETE');
  const orphan = await find([]);
  assert.equal(orphan.element, null);
  assert.equal(orphan.elementDeleted, true);
  assert.equal(await find(['--resolved']), undefined);
});

await check('comment add, reply and resolve several at once, as the agent', async () => {
  const added = JSON.parse((await cli(['comment', 'add', 'Which environment?', '--element', element.id])).stdout);
  assert.equal(added.messages[0].from, 'agent');
  const a = (await call('/api/comments', 'POST', { text: 'one', x: 1, y: 1 })).body.comment;
  const b = (await call('/api/comments', 'POST', { text: 'two', x: 2, y: 2 })).body.comment;
  const replied = JSON.parse((await cli(['comment', 'reply', a.id, 'On it'])).stdout);
  assert.deepEqual(replied.messages.map(m => m.from), ['user', 'agent']);
  const result = await cli(['comment', 'resolve', a.id, b.id, '--note', 'Done']);
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout).resolved, [a.id, b.id]);
  const after = (await call('/api/comments?status=resolved')).body.comments;
  for (const id of [a.id, b.id]) assert.equal(after.find(c => c.id === id).messages.at(-1).text, 'Done');
});

await check('comment usage errors exit 2 and unknown ids exit 1', async () => {
  for (const args of [['comment'], ['comment', 'bogus'], ['comment', 'add'], ['comment', 'reply', 'x'], ['comment', 'resolve'],
    ['comment', 'list', '--open', '--resolved'], ['comment', 'add', 'hi', '--at', 'one,two'], ['comment', 'add', 'hi', '--at', '1,']]) {
    assert.equal((await cli(args)).code, 2, args.join(' '));
  }
  const missing = await cli(['comment', 'resolve', 'nope']);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /Comment not found/);
  const real = (await call('/api/comments', 'POST', { text: 'partial', x: 1, y: 1 })).body.comment;
  const partial = await cli(['comment', 'resolve', real.id, 'nope']);
  assert.equal(partial.code, 1);
  assert.ok(partial.stderr.includes(`already resolved: ${real.id}`), partial.stderr);
});

await check('updates reach every WebSocket client', async () => {
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}`);
  const heard = [];
  socket.on('message', raw => { const m = JSON.parse(raw.toString()); if (m.type.startsWith('comment_')) heard.push(m); });
  await new Promise((resolve, reject) => { socket.on('open', resolve); socket.on('error', reject); });
  const { body: { comment } } = await call('/api/comments', 'POST', { text: 'live', x: 1, y: 1 });
  await call(`/api/comments/${comment.id}/resolve`, 'POST', { note: 'ok' });
  await call(`/api/comments/${comment.id}`, 'DELETE');
  for (let i = 0; i < 40 && heard.length < 3; i++) await sleep(25);
  socket.close();
  assert.deepEqual(heard.map(m => m.type), ['comment_updated', 'comment_updated', 'comment_deleted']);
  assert.equal(heard[1].comment.status, 'resolved');
  assert.equal(heard[2].id, comment.id);
});

await check('clearing the canvas leaves comments alone', async () => {
  const before = (await call('/api/comments')).body.count;
  await call('/api/elements/clear', 'DELETE');
  assert.equal((await call('/api/comments')).body.count, before);
});

await check('a website cannot read or write comments', async () => {
  for (const [method, path, body] of [['GET', '/api/comments'], ['POST', '/api/comments', { text: 'planted', x: 0, y: 0 }]]) {
    const res = await call(path, method, body, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' });
    assert.equal(res.status, 403, `${method} ${path}`);
  }
});

await check('a comment holds at most 50 messages and the canvas 200 comments', async () => {
  const { body: { comment } } = await call('/api/comments', 'POST', { text: 'chat', x: 1, y: 1 });
  let last;
  for (let i = 0; i < 50; i++) last = await call(`/api/comments/${comment.id}/messages`, 'POST', { text: `m${i}` });
  assert.equal(last.status, 409);
  let created = 0;
  for (;;) {
    const res = await call('/api/comments', 'POST', { text: 'bulk', x: 1, y: 1 });
    if (res.status === 409) break;
    created++;
    assert.ok(created < 300, 'no limit reached');
  }
  assert.equal((await call('/api/comments')).body.count, 200);
});
await server.stop();

const dataDir = mkdtempSync(join(tmpdir(), 'comments-'));
const first = await startServer({ DAIGRAM_DATA_DIR: dataDir });
const anchored = (await first.call('/api/elements', 'POST', { type: 'ellipse', x: 10, y: 20, width: 50, height: 50 })).body.element;
const saved = (await first.call('/api/comments', 'POST', { text: 'keep me', x: 30, y: 40, anchorElementId: anchored.id })).body.comment;
await first.call(`/api/comments/${saved.id}/resolve`, 'POST', { note: 'noted' });
await first.call('/api/comments', 'POST', { text: 'the last write is a create', x: 1, y: 1 });
const written = (await first.call('/api/comments')).body.comments;
await first.stop();

await check('comments survive a restart with durable state', async () => {
  const second = await startServer({ DAIGRAM_DATA_DIR: dataDir });
  try {
    assert.deepEqual((await second.call('/api/comments')).body.comments, written);
  } finally {
    await second.stop();
  }
});
rmSync(dataDir, { recursive: true, force: true });

const checkpoint = (comments) => {
  const directory = mkdtempSync(join(tmpdir(), 'comments-'));
  const state = { schemaVersion: 1, elements: [], files: [], snapshots: [] };
  writeFileSync(join(directory, 'canvas-state-v1.json'), JSON.stringify(comments === undefined ? state : { ...state, comments }));
  return directory;
};

await check('a checkpoint written before comments existed still loads', async () => {
  const directory = checkpoint();
  const old = await startServer({ DAIGRAM_DATA_DIR: directory });
  try {
    assert.deepEqual((await old.call('/api/comments')).body.comments, []);
  } finally {
    await old.stop();
    rmSync(directory, { recursive: true, force: true });
  }
});

for (const [name, bad] of [['a malformed comment', [{ id: 'broken' }]], ['a null comments field', null]]) await check(`${name} in a checkpoint stops startup instead of loading half a canvas`, async () => {
  const directory = checkpoint(bad);
  const child = spawn(process.execPath, ['dist/server.js'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: String(await freePort()), LOG_LEVEL: 'error', DAIGRAM_DATA_DIR: directory }, stdio: 'ignore',
  });
  const code = await Promise.race([new Promise(resolve => child.on('exit', resolve)), sleep(10000).then(() => 'still running')]);
  child.kill('SIGKILL');
  rmSync(directory, { recursive: true, force: true });
  assert.ok(code !== 0 && code !== 'still running', `exit: ${code}`);
});

if (failures.length) {
  process.stdout.write(`\n${failures.length} failed\n`);
  process.exit(1);
}
process.stdout.write('\nall comment checks passed\n');
