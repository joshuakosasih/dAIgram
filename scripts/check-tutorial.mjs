#!/usr/bin/env node
// The tutorial canvas: made once on a first start, and never again after it is deleted.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort } from './lib/free-port.mjs';

const serverPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'server.js');
let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 3).join('\n     ')}`); }
}

async function start(env = {}) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn('node', [serverPath], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', ENABLE_CANVAS_SYNC: 'true', ...env }, stdio: 'ignore' });
  const deadline = Date.now() + 20000;
  for (;;) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('the server did not start');
    await new Promise(r => setTimeout(r, 100));
  }
  const call = async (path, method = 'GET', body) => (await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) })).json();
  const canvases = async () => (await call('/api/canvases')).canvases.map(c => c.id);
  const stop = () => new Promise(resolve => { child.once('exit', resolve); child.kill('SIGTERM'); });
  return { call, canvases, stop };
}

await check('a first start has a tutorial canvas whose links all lead somewhere, and its comment is pinned on a shape', async () => {
  const server = await start();
  try {
    assert.deepEqual(await server.canvases(), ['main', 'tutorial']);
    assert.equal((await server.call('/api/elements')).elements.length, 0, 'the main canvas is left empty');
    const { elements } = await server.call('/c/tutorial/api/elements');
    const ids = new Set(elements.map(e => e.id));
    const frames = elements.filter(e => e.type === 'frame');
    assert.equal(frames.length, 8);
    const links = elements.filter(e => e.link);
    assert.ok(links.length >= 8);
    const inside = links.filter(e => !e.link.startsWith('https://'));
    assert.ok(inside.length < links.length, 'one link goes to another website');
    for (const e of inside) assert.ok(ids.has(/element=([^&]+)/.exec(e.link)[1]), `${e.id} links to something`);
    for (const e of elements.filter(e => e.frameId)) assert.ok(frames.some(f => f.id === e.frameId), `${e.id} is in a frame`);
    const [comment] = (await server.call('/c/tutorial/api/comments')).comments;
    assert.ok(ids.has(comment.anchorElementId));
  } finally { await server.stop(); }
});

await check('the tutorial is made once in a data directory: a deleted one is not made again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'daigram-tutorial-'));
  const env = { DAIGRAM_DATA_DIR: dir };
  let server = await start(env);
  assert.deepEqual(await server.canvases(), ['main', 'tutorial']);
  await server.stop();
  server = await start(env);
  assert.deepEqual(await server.canvases(), ['main', 'tutorial'], 'kept across a restart');
  assert.equal((await server.call('/c/tutorial/api/elements')).elements.length > 30, true);
  await server.call('/api/canvases/tutorial', 'DELETE');
  await server.stop();
  server = await start(env);
  try { assert.deepEqual(await server.canvases(), ['main']); } finally { await server.stop(); }
});

await check('DAIGRAM_TUTORIAL=off makes none, and a data directory that already holds work gets none later', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'daigram-tutorial-'));
  let server = await start({ DAIGRAM_DATA_DIR: dir, DAIGRAM_TUTORIAL: 'off' });
  assert.deepEqual(await server.canvases(), ['main']);
  await server.call('/api/elements', 'POST', { type: 'rectangle', x: 0, y: 0, width: 100, height: 50 });
  await server.stop();
  server = await start({ DAIGRAM_DATA_DIR: dir });
  try { assert.deepEqual(await server.canvases(), ['main']); } finally { await server.stop(); }
});

process.exit(failed ? 1 : 0);
