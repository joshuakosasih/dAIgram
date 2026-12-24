#!/usr/bin/env node
// POST /api/import: a scene file sent as the body (an embedded-scene PNG, or scene JSON) lands on the canvas it is sent to.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort } from './lib/free-port.mjs';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const child = spawn('node', [join(root, 'dist', 'server.js')], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', EXPRESS_SERVER_URL: base, ENABLE_CANVAS_SYNC: 'true' }, stdio: 'ignore' });
const json = (path, init = {}) => fetch(`${base}${path}`, init).then(async res => ({ status: res.status, body: await res.json() }));
const live = async (canvas = '') => (await json(`${canvas}/api/elements`)).body.elements.filter(e => !e.isDeleted);
const post = (path, body, type) => json(path, { method: 'POST', headers: { 'content-type': type }, body });
const post_json = (path, value) => post(path, JSON.stringify(value), 'application/json');

try {
  const deadline = Date.now() + 20000;
  for (;;) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('the server did not start');
    await new Promise(r => setTimeout(r, 100));
  }
  // A picture that carries its scene, as the editor exports it.
  await post_json('/api/elements/batch', { elements: [
    { id: 'a', type: 'rectangle', x: 0, y: 0, width: 120, height: 60, text: 'Alpha' },
    { id: 'b', type: 'rectangle', x: 300, y: 0, width: 120, height: 60, text: 'Beta' }
  ] });
  const exported = await post_json('/api/export/image', { format: 'png', embedScene: true });
  assert.equal(exported.status, 200);
  const png = Buffer.from(exported.body.data, 'base64');
  const clear = () => fetch(`${base}/api/elements/clear`, { method: 'DELETE' });
  const shapes = async (canvas) => (await live(canvas)).filter(e => e.type === 'rectangle').map(e => e.id).sort();

  await check('an embedded-scene PNG is imported onto the canvas, merging with what is there', async () => {
    await clear();
    const done = await post('/api/import', png, 'image/png');
    assert.equal(done.status, 200);
    assert.deepEqual([done.body.success, done.body.mode], [true, 'merge']);
    assert.deepEqual(await shapes(''), ['a', 'b']);
    assert.equal((await post('/api/import', png, 'image/png')).status, 200, 'again, on top');
  });

  await check('mode=replace swaps the canvas for the file', async () => {
    const done = await post('/api/import?mode=replace', png, 'image/png');
    assert.equal(done.status, 200);
    assert.equal(done.body.mode, 'replace');
    assert.deepEqual(await shapes(''), ['a', 'b']);
  });

  await check('scene JSON is imported too, and a canvas prefix imports onto that canvas only', async () => {
    const made = await json('/api/canvases', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Imported' }) });
    const id = made.body.canvas.id;
    const done = await post_json(`/c/${id}/api/import`, { type: 'excalidraw', elements: [{ id: 'j', type: 'rectangle', x: 0, y: 0, width: 100, height: 50, text: 'FromJson' }] });
    assert.equal(done.status, 200);
    assert.deepEqual(await shapes(`/c/${id}`), ['j']);
    assert.deepEqual(await shapes(''), ['a', 'b'], 'main is untouched');
  });

  await check('nothing, a picture without a scene, a bad mode and a non-scene are refused with a reason', async () => {
    assert.equal((await post('/api/import', Buffer.alloc(0), 'image/png')).status, 400);
    const plain = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    const noScene = await post('/api/import', plain, 'image/png');
    assert.equal(noScene.status, 400);
    assert.match(noScene.body.error, /scene/i);
    assert.equal((await post('/api/import?mode=wipe', png, 'image/png')).status, 400);
    assert.equal((await post_json('/api/import', { elements: [] })).status, 400);
    assert.deepEqual(await shapes(''), ['a', 'b'], 'a refused file changes nothing');
  });

  await check('a picture exported with its scene says which canvas, and which frame, it came from', async () => {
    await clear();
    const uidOf = async (id) => (await json('/api/canvases')).body.canvases.find(c => c.id === id).uid;
    await post_json('/api/elements/batch', { elements: [{ id: 'a', type: 'rectangle', x: 0, y: 0, width: 120, height: 60 }, { id: 'f', type: 'frame', name: 'Detail', x: -20, y: -20, width: 400, height: 200 }] });
    const whole = Buffer.from((await post_json('/api/export/image', { format: 'png', embedScene: true })).body.data, 'base64');
    const done = await post('/api/import?mode=replace', whole, 'image/png');
    assert.deepEqual(done.body.origin, { canvas: await uidOf('main') });
    const framed = Buffer.from((await post_json('/api/export/image', { format: 'png', embedScene: true, frameId: 'f' })).body.data, 'base64');
    assert.deepEqual((await post('/api/import?mode=replace', framed, 'image/png')).body.origin, { canvas: await uidOf('main'), frame: 'Detail' });

    const made = (await json('/api/canvases', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Elsewhere' }) })).body.canvas;
    await post_json(`/c/${made.id}/api/elements/batch`, { elements: [{ id: 'z', type: 'rectangle', x: 0, y: 0, width: 50, height: 50 }] });
    const other = Buffer.from((await post_json(`/c/${made.id}/api/export/image`, { format: 'png', embedScene: true })).body.data, 'base64');
    const origin = (await post('/api/import', other, 'image/png')).body.origin;
    assert.equal(origin.canvas, made.uid);
    assert.equal(made.uid, await uidOf(made.id), 'the id the canvas is made with is the one it lists');
    assert.notEqual(origin.canvas, await uidOf('main'), 'each canvas names itself');
  });

  await check('a scene with no origin, or a made-up one that is not a short id, reports none', async () => {
    await clear();
    const elements = [{ id: 'q', type: 'rectangle', x: 0, y: 0, width: 50, height: 50 }];
    assert.equal((await post_json('/api/import', { type: 'excalidraw', elements })).body.origin, undefined);
    assert.equal((await post_json('/api/import', { type: 'excalidraw', elements, daigram: { canvas: 'x'.repeat(500) } })).body.origin, undefined);
    assert.equal((await post_json('/api/import', { type: 'excalidraw', elements, daigram: { canvas: 7 } })).body.origin, undefined);
    assert.deepEqual((await post_json('/api/import', { type: 'excalidraw', elements, daigram: { canvas: 'abc', frame: 5 } })).body.origin, { canvas: 'abc' });
  });

  await check('what Excalidraw discards on opening a file is not put on the canvas', async () => {
    const elements = [{ id: 'kept', type: 'rectangle', x: 0, y: 0, width: 100, height: 50 }, { id: 'dot', type: 'arrow', x: 5, y: 5, points: [[0, 0]] }];
    assert.equal((await post_json('/api/import?mode=replace', { type: 'excalidraw', elements })).body.imported, 1);
    assert.deepEqual((await live()).map(e => e.id), ['kept']);
    const joined = [...elements, { id: 'other', type: 'rectangle', x: 300, y: 0, width: 100, height: 50 }, { id: 'link', type: 'arrow', x: 0, y: 0, points: [], start: { id: 'kept' }, end: { id: 'other' } }];
    assert.equal((await post_json('/api/import?mode=replace', { type: 'excalidraw', elements: joined })).body.imported, 3);
    assert.equal((await live()).find(e => e.id === 'link').points.length, 2);
  });
} finally {
  child.kill('SIGTERM');
}
process.exit(failed ? 1 : 0);
