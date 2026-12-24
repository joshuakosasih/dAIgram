#!/usr/bin/env node
// `edit <picture.png>`: the scene in a PNG goes on a canvas of its own and each change is written back into the same file.
// Loopback only. Run after `npm run build`: node scripts/check-png-edit.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import WebSocket from 'ws';
import { freePort } from './lib/free-port.mjs';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 5).join('\n     ')}`);
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (test, what) => {
  for (let i = 0; i < 100; i++) { if (await test()) return; await sleep(100); }
  throw new Error(`Timed out waiting for ${what}`);
};

const dir = mkdtempSync(join(tmpdir(), 'daigram-edit-'));
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, HOST: '127.0.0.1', PORT: String(port), EXPRESS_SERVER_URL: base, LOG_LEVEL: 'error', DAIGRAM_TUTORIAL: 'off' };
const server = spawn(process.execPath, ['dist/server.js'], { env, stdio: 'ignore' });
await until(async () => (await fetch(`${base}/health`).catch(() => null))?.ok, 'the server');

const { extractPngScene, embedPngScene } = await import('../dist/core/png-scene.js');
const sceneOf = file => JSON.parse(extractPngScene(readFileSync(file)));
// The first pixel of an RGBA picture: past the row's filter byte it is stored as it is.
const firstPixel = (png) => {
  const data = [];
  for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12) {
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  return [...inflateSync(Buffer.concat(data)).subarray(1, 5)];
};
const api = async (path, method = 'GET', body) => (await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) })).json();

const run = (args, extra) => {
  const child = spawn(process.execPath, ['dist/bin.js', ...args], { env: { ...env, ...extra } });
  const session = { child, out: '', err: '' };
  child.stdout.on('data', d => { session.out += d; });
  child.stderr.on('data', d => { session.err += d; });
  session.done = new Promise(resolve => child.on('close', resolve));
  return session;
};

const pixel = { id: 'pixel', mimeType: 'image/png', created: 1, dataURL: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=' };
const source = {
  elements: [
    { id: 'box', type: 'rectangle', x: 0, y: 0, width: 200, height: 100, angle: 0.5, customData: { kept: true }, label: { text: 'Orders' } },
    { id: 'image', type: 'image', x: 300, y: 0, width: 40, height: 40, fileId: 'pixel', status: 'saved', scale: [1, 1] }
  ],
  files: { pixel }
};
async function picture(name, flags = [], scene = source) {
  writeFileSync(join(dir, `${name}.excalidraw`), JSON.stringify(scene));
  const out = join(dir, `${name}.excalidraw.png`);
  const render = run(['render', join(dir, `${name}.excalidraw`), '--out', out, ...flags]);
  assert.equal(await render.done, 0, render.err);
  return out;
}

// Starts `edit` and waits for its canvas.
async function open(file) {
  const session = run(['edit', file, '--no-open']);
  await until(() => /\/c\/[\w-]+/.test(session.err), `the canvas of ${file}: ${session.err}`);
  session.canvas = session.err.match(/\/c\/([\w-]+)/)[1];
  return session;
}
const add = (session) => api(`/c/${session.canvas}/api/elements`, 'POST', { id: 'added', type: 'ellipse', x: 0, y: 200, width: 80, height: 80 });
const finish = async (session) => { session.child.kill('SIGINT'); const code = await session.done; return { code, result: code === 0 ? JSON.parse(session.out) : undefined }; };
const canvasIds = async () => (await api('/api/canvases')).canvases.map(c => c.id);

await check('a change is saved into the same picture, the rest of the scene is kept, and the file as it was is backed up', async () => {
  const file = await picture('change', ['--embed-scene', '--scale', '2']);
  chmodSync(file, 0o640);
  const before = readFileSync(file);
  const session = await open(file);
  await sleep(2500);
  assert.ok(before.equals(readFileSync(file)), 'nothing is written while nothing changes');
  await add(session);
  await until(() => /Saved /.test(session.err), 'the save');
  const scene = sceneOf(file);
  const ids = scene.elements.map(e => e.id);
  assert.ok(['box', 'image', 'added'].every(id => ids.includes(id)), ids.join());
  const box = scene.elements.find(e => e.id === 'box');
  assert.deepEqual([box.angle, box.customData], [0.5, { kept: true }]);
  assert.equal(scene.files.pixel.dataURL, pixel.dataURL);
  assert.equal(statSync(file).mode & 0o777, 0o640);
  const { code, result } = await finish(session);
  assert.equal(code, 0, session.err);
  assert.equal(result.saves, 1);
  assert.ok(before.equals(readFileSync(result.backup)));
  assert.ok(!(await canvasIds()).includes(session.canvas), 'its canvas is removed');
  assert.deepEqual(readdirSync(dir).filter(name => name.endsWith('.tmp')), []);
});

await check('a change made just before Ctrl+C is saved, through a symlink without replacing it', async () => {
  const file = await picture('late', ['--embed-scene']);
  const link = join(dir, 'link.png');
  symlinkSync(file, link);
  const session = await open(link);
  await add(session);
  const { code, result } = await finish(session);
  assert.equal(code, 0, session.err);
  assert.equal(result.saves, 1);
  assert.ok(lstatSync(link).isSymbolicLink());
  assert.ok(sceneOf(file).elements.some(e => e.id === 'added'));
});

await check('a session with no change leaves the file byte for byte', async () => {
  const file = await picture('same', ['--embed-scene']);
  const before = readFileSync(file);
  const session = await open(file);
  const { code, result } = await finish(session);
  assert.equal(code, 0, session.err);
  assert.deepEqual([result.saves, result.backup], [0, undefined]);
  assert.ok(before.equals(readFileSync(file)));
});

await check('the scale and a transparent or dark background of the picture are kept', async () => {
  const pixelOf = async (name, flags) => {
    const file = await picture(name, ['--embed-scene', '--scale', '2', ...flags]);
    const before = readFileSync(file);
    const session = await open(file);
    await api(`/c/${session.canvas}/api/elements/box`, 'PUT', { backgroundColor: '#ffc9c9' });
    assert.equal((await finish(session)).code, 0, session.err);
    const after = readFileSync(file);
    assert.ok(!after.equals(before));
    assert.equal(after.readUInt32BE(16), before.readUInt32BE(16), 'same width');
    return [before, after].map(firstPixel);
  };
  const clear = await pixelOf('clear', ['--no-background']);
  const dark = await pixelOf('dark', ['--dark']);
  assert.deepEqual(clear[1], clear[0]);
  assert.equal(clear[1][3], 0);
  assert.deepEqual(dark[1], dark[0]);
});

await check('a PNG without a scene, or a file that is not a PNG, is refused and left alone', async () => {
  for (const file of [await picture('plain'), join(dir, 'change.excalidraw')]) {
    const before = readFileSync(file);
    const canvases = await canvasIds();
    const session = run(['edit', file, '--no-open']);
    assert.equal(await session.done, 1);
    assert.match(session.err, /no embedded Excalidraw scene|not a PNG/);
    assert.ok(before.equals(readFileSync(file)));
    assert.deepEqual(await canvasIds(), canvases);
  }
});

await check('a file changed by something else is not overwritten, and the drawing stays on its canvas', async () => {
  const file = await picture('theirs', ['--embed-scene']);
  const session = await open(file);
  writeFileSync(file, 'their new content');
  await add(session);
  await until(() => /changed by something else/.test(session.err), 'the refusal');
  assert.equal((await finish(session)).code, 1);
  assert.equal(readFileSync(file, 'utf8'), 'their new content');
  assert.ok((await canvasIds()).includes(session.canvas));
});

await check('an emptied canvas does not empty the picture', async () => {
  const file = await picture('empty', ['--embed-scene']);
  const before = readFileSync(file);
  const session = await open(file);
  await api(`/c/${session.canvas}/api/elements/clear`, 'DELETE');
  await until(() => /canvas is empty/.test(session.err), 'the refusal');
  assert.equal((await finish(session)).code, 1);
  assert.ok(before.equals(readFileSync(file)));
});

// What a picture from Excalidraw, or from an older daigram, is: the scene with no record of how it was drawn.
const forget = (file) => {
  const scene = sceneOf(file);
  const { picture: look, ...rest } = scene.daigram;
  writeFileSync(file, embedPngScene(readFileSync(file), JSON.stringify({ ...scene, daigram: rest })));
  return look;
};
const size = file => [readFileSync(file).readUInt32BE(16), readFileSync(file).readUInt32BE(20)];
const framed = {
  elements: [
    { id: 'in', type: 'rectangle', x: -20, y: 10, width: 400, height: 80, frameId: 'frame', backgroundColor: '#1e1e1e', fillStyle: 'solid' },
    { id: 'frame', type: 'frame', name: 'One', x: 0, y: 0, width: 200, height: 100 }
  ]
};
const onBackground = (viewBackgroundColor) => ({ ...source, appState: { viewBackgroundColor } });

await check('how a picture was drawn is taken from its record, or found by drawing it again: padding, theme, any background colour, a frame', async () => {
  const variants = [
    ['padding', ['--scale', '2', '--padding', '60'], source],
    ['seethrough-dark', ['--dark', '--no-background'], source],
    ['nearly-black', [], onBackground('#222')],
    ['dark-named', ['--dark'], onBackground('navy')],
    ['one-frame', ['--scale', '2', '--frame', 'frame'], framed]
  ];
  for (const [name, flags, scene] of variants) {
    for (const recorded of [true, false]) {
      const file = await picture(`${name}-${recorded}`, ['--embed-scene', ...flags], scene);
      const look = recorded ? sceneOf(file).daigram.picture : forget(file);
      const [was, corner] = [size(file), firstPixel(readFileSync(file))];
      const session = await open(file);
      await api(`/c/${session.canvas}/api/elements/${scene.elements[0].id}`, 'PUT', { opacity: 90 });
      assert.equal((await finish(session)).code, 0, `${name}: ${session.err}`);
      assert.deepEqual(size(file), was, name);
      assert.deepEqual(firstPixel(readFileSync(file)), corner, name);
      const now = sceneOf(file).daigram.picture;
      assert.deepEqual([now.background, now.dark, now.scale], [look.background, look.dark, look.scale], `${name} ${recorded}`);
    }
  }
});

await check('a frame\'s picture keeps its crop with no name or a long one, and shows everything once a shape leaves the frame', async () => {
  const inside = (name) => ({
    elements: [
      { id: 'in', type: 'rectangle', x: 10, y: 10, width: 60, height: 40, frameId: 'frame' },
      { id: 'other', type: 'rectangle', x: 90, y: 10, width: 300, height: 40, frameId: 'frame' },
      { id: 'frame', type: 'frame', name, x: 0, y: 0, width: 200, height: 100 }
    ]
  });
  for (const [name, frame, recorded] of [['unnamed', null, true], ['unnamed-old', null, false], ['long', 'n'.repeat(90), true], ['long-old', 'n'.repeat(90), false]]) {
    const file = await picture(`frame-${name}`, ['--embed-scene', '--frame', 'frame'], inside(frame));
    if (!recorded) forget(file);
    const was = size(file);
    const session = await open(file);
    await api(`/c/${session.canvas}/api/elements/in`, 'PUT', { opacity: 90 });
    assert.equal((await finish(session)).code, 0, `${name}: ${session.err}`);
    assert.deepEqual(size(file), was, name);
  }
  const magic = inside('M');
  magic.elements[2].type = 'magicframe';
  for (const recorded of [true, false]) {
    const cropped = await picture(`magic-${recorded}`, ['--embed-scene', '--frame', 'frame'], magic);
    if (!recorded) forget(cropped);
    const cropSize = size(cropped);
    const editing = await open(cropped);
    await api(`/c/${editing.canvas}/api/elements/in`, 'PUT', { opacity: 90 });
    assert.equal((await finish(editing)).code, 0, `magicframe: ${editing.err}`);
    assert.deepEqual(size(cropped), cropSize, 'magicframe');
  }
  const file = await picture('dragged', ['--embed-scene', '--frame', 'frame'], inside('F'));
  const was = size(file);
  const session = await open(file);
  await api(`/c/${session.canvas}/api/elements/in`, 'PUT', { x: 500, frameId: null });
  const { code, result } = await finish(session);
  assert.equal(code, 0, session.err);
  assert.equal(result.saves, 1);
  assert.ok(size(file)[0] > was[0], 'the whole canvas');
  assert.deepEqual(sceneOf(file).elements.map(e => e.id).sort(), ['frame', 'in', 'other']);
});

await check('a picture that does not look like its scene drawn any way is refused and left alone', async () => {
  const file = await picture('odd', ['--embed-scene']);
  const other = await picture('other', ['--embed-scene'], framed);
  writeFileSync(file, embedPngScene(readFileSync(other), JSON.stringify({ ...sceneOf(file), daigram: {} })));
  const before = readFileSync(file);
  const session = run(['edit', file, '--no-open']);
  assert.equal(await session.done, 1);
  assert.match(session.err, /Cannot tell how this picture was drawn/);
  assert.ok(before.equals(readFileSync(file)));
});

await check('an unrecorded picture larger than daigram draws is refused rather than shrunk', async () => {
  const file = await picture('large', ['--embed-scene']);
  forget(file);
  const before = readFileSync(file);
  const session = run(['edit', file, '--no-open'], { DAIGRAM_RENDER_MAX_DIM: '100' });
  assert.equal(await session.done, 1);
  assert.match(session.err, /DAIGRAM_RENDER_MAX_DIM=/);
  assert.ok(before.equals(readFileSync(file)));
});

await check('bringing a shape to the front is saved', async () => {
  const file = await picture('stacking', ['--embed-scene']);
  const session = await open(file);
  await api(`/c/${session.canvas}/api/elements/order`, 'POST', { ids: ['box'], to: 'front' });
  const { code, result } = await finish(session);
  assert.equal(code, 0, session.err);
  assert.equal(result.saves, 1);
  const ids = sceneOf(file).elements.map(e => e.id);
  assert.ok(ids.indexOf('box') > ids.indexOf('image'), ids.join());
});

await check('the mode is kept whatever the umask', async () => {
  const file = await picture('mode', ['--embed-scene']);
  chmodSync(file, 0o666);
  const session = await open(file);
  await add(session);
  assert.equal((await finish(session)).code, 0, session.err);
  assert.equal(statSync(file).mode & 0o777, 0o666);
});

await check('with a tab still open, what it sends just after Ctrl+C is saved and the canvas is kept', async () => {
  const file = await picture('tab', ['--embed-scene']);
  const session = await open(file);
  const tab = new WebSocket(`ws://127.0.0.1:${port}/c/${session.canvas}`);
  await new Promise((resolve, reject) => { tab.onopen = resolve; tab.onerror = reject; });
  session.child.kill('SIGINT');
  await sleep(1500);
  await add(session);
  assert.equal(await session.done, 0, session.err);
  tab.close();
  assert.ok(sceneOf(file).elements.some(e => e.id === 'added'));
  assert.ok((await canvasIds()).includes(session.canvas));
  assert.match(session.err, /A tab is still open/);
});

await check('a canvas that took the place of the session\'s own is neither saved from nor deleted', async () => {
  const file = await picture('replaced', ['--embed-scene']);
  const before = readFileSync(file);
  const session = await open(file);
  const { canvases } = await api('/api/canvases');
  const { name } = canvases.find(c => c.id === session.canvas);
  await api(`/api/canvases/${session.canvas}`, 'DELETE');
  const { canvas } = await api('/api/canvases', 'POST', { name });
  assert.equal(canvas.id, session.canvas);
  await api(`/c/${canvas.id}/api/elements`, 'POST', { type: 'ellipse', x: 0, y: 0, width: 50, height: 50 });
  assert.equal(await session.done, 1);
  assert.match(session.err, /canvas of this session is gone/);
  assert.ok(before.equals(readFileSync(file)));
  assert.ok((await canvasIds()).includes(canvas.id));
});

server.kill('SIGTERM');
rmSync(dir, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
