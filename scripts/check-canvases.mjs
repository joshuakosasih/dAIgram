#!/usr/bin/env node
// Several canvases in one server: addressing, isolation, persistence, management and the WebSocket.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { freePort } from './lib/free-port.mjs';

const serverPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'server.js');
const dataDir = mkdtempSync(join(tmpdir(), 'daigram-canvases-'));

let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 3).join('\n     ')}`);
  }
}

async function start(env = {}) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn('node', [serverPath], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', ENABLE_CANVAS_SYNC: 'true', DAIGRAM_TUTORIAL: 'off', ...env },
    stdio: 'ignore',
  });
  const deadline = Date.now() + 20000;
  for (;;) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('the server did not start');
    await new Promise(r => setTimeout(r, 100));
  }
  const call = async (path, method = 'GET', body) => {
    const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const stop = () => new Promise(resolve => { child.once('exit', resolve); child.kill('SIGTERM'); });
  return { base, port, call, stop };
}

const rect = (id, x = 0) => ({ id, type: 'rectangle', x, y: 0, width: 50, height: 50 });
const ids = async (server, prefix = '') => (await server.call(`${prefix}/api/elements`)).body.elements.map(e => e.id).sort();

function open(server, path) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}${path}`);
    const seen = [];
    ws.on('message', raw => seen.push(JSON.parse(raw.toString())));
    ws.on('open', () => setTimeout(() => resolve({ ws, seen }), 150));
    ws.on('close', code => { if (seen.length === 0) resolve({ ws, seen, closed: code }); });
    ws.on('error', reject);
  });
}

let server = await start({ DAIGRAM_DATA_DIR: dataDir });

await check('a new canvas is empty and separate from the main one', async () => {
  await server.call('/api/elements', 'POST', rect('on-main'));
  const created = await server.call('/api/canvases', 'POST', { name: 'Flink notes' });
  assert.equal(created.body.canvas.id, 'flink-notes');
  assert.equal(created.body.canvas.name, 'Flink notes');
  assert.deepEqual(await ids(server, '/c/flink-notes'), []);
  await server.call('/c/flink-notes/api/elements', 'POST', rect('on-other'));
  assert.deepEqual(await ids(server, '/c/flink-notes'), ['on-other']);
  assert.deepEqual(await ids(server), ['on-main']);
});

await check('the same name gets a fresh id, and bad names are refused', async () => {
  assert.equal((await server.call('/api/canvases', 'POST', { name: 'Flink notes' })).body.canvas.id, 'flink-notes-2');
  assert.equal((await server.call('/api/canvases', 'POST', { name: '   ' })).status, 400);
  assert.equal((await server.call('/api/canvases', 'POST', { name: 'x'.repeat(81) })).status, 400);
  assert.equal((await server.call('/api/canvases', 'POST', {})).status, 400);
});

await check('the list holds every canvas, the main one first', async () => {
  const list = (await server.call('/api/canvases')).body.canvases;
  assert.equal(list[0].id, 'main');
  assert.deepEqual(list.map(c => c.id).sort(), ['flink-notes', 'flink-notes-2', 'main']);
});

await check('an unknown or malformed canvas is a 404, for the API and for the page', async () => {
  assert.equal((await server.call('/c/nope/api/elements')).status, 404);
  assert.equal((await server.call('/c/Bad_Id/api/elements')).status, 404);
  assert.equal((await server.call('/C/Flink-Notes/api/elements')).status, 404);
  assert.equal((await server.call('/C/flink-notes/api/elements')).status, 200);
  assert.equal((await fetch(`${server.base}/c/nope`)).status, 404);
  assert.equal((await fetch(`${server.base}/c/flink-notes`, { redirect: 'manual' })).status, 200, 'the page is served in place, with no redirect to a trailing slash');
});

await check('comments, safety copies and clearing stay on their own canvas', async () => {
  await server.call('/c/flink-notes/api/comments', 'POST', { text: 'only here', x: 1, y: 1 });
  assert.equal((await server.call('/api/comments')).body.comments.length, 0);
  assert.equal((await server.call('/c/flink-notes/api/comments')).body.comments.length, 1);
  await server.call('/c/flink-notes/api/elements/clear', 'DELETE');
  assert.deepEqual(await ids(server, '/c/flink-notes'), []);
  assert.deepEqual(await ids(server), ['on-main']);
  const other = (await server.call('/c/flink-notes/api/snapshots')).body.snapshots.map(s => s.name);
  assert.ok(other.some(name => name.startsWith('auto-')), 'the clear kept a copy on its own canvas');
  assert.equal((await server.call('/api/snapshots')).body.snapshots.length, 0, 'the main canvas got none');
  await server.call('/c/flink-notes/api/elements', 'POST', rect('on-other'));
});

await check('a tab hears only the canvas it opened, and an unknown canvas is refused', async () => {
  const main = await open(server, '/');
  const other = await open(server, '/c/flink-notes');
  assert.deepEqual(other.seen[0].elements.map(e => e.id), ['on-other']);
  assert.deepEqual(main.seen[0].elements.map(e => e.id), ['on-main']);
  main.seen.length = other.seen.length = 0;
  await server.call('/api/elements', 'POST', rect('main-two'));
  await new Promise(r => setTimeout(r, 200));
  assert.equal(main.seen.some(m => m.type === 'element_created'), true);
  assert.equal(other.seen.some(m => m.type === 'element_created'), false, 'the other canvas heard the main one');
  main.ws.close(); other.ws.close();
  const missing = await open(server, '/c/nope');
  assert.equal(missing.closed, 4404);
  await server.call('/api/elements/main-two', 'DELETE');
});

await check('the main canvas keeps the data directory and the others sit under canvases/', async () => {
  assert.ok(existsSync(join(dataDir, 'canvas-state-v1.json')));
  assert.ok(existsSync(join(dataDir, 'canvases', 'flink-notes', 'canvas-state-v1.json')));
});

await check('canvases survive a restart, each with its own scene, name and comments', async () => {
  await server.call('/api/canvases/flink-notes', 'PUT', { name: 'Flink' });
  const before = Object.fromEntries((await server.call('/api/canvases')).body.canvases.map(c => [c.id, c.uid]));
  assert.ok(Object.values(before).every(uid => /^[0-9a-f-]{36}$/.test(uid)), 'every canvas has an id of its own');
  assert.equal(new Set(Object.values(before)).size, Object.keys(before).length, 'and they differ');
  await server.stop();
  server = await start({ DAIGRAM_DATA_DIR: dataDir });
  assert.deepEqual(await ids(server), ['on-main']);
  assert.deepEqual(await ids(server, '/c/flink-notes'), ['on-other']);
  assert.equal((await server.call('/c/flink-notes/api/comments')).body.comments.length, 1);
  const names = (await server.call('/api/canvases')).body.canvases.map(c => c.name);
  assert.ok(names.includes('Flink') && names.includes('Main'));
  const after = Object.fromEntries((await server.call('/api/canvases')).body.canvases.map(c => [c.id, c.uid]));
  assert.deepEqual(after, before, 'the ids stay the same across a restart, the main canvas included');
});

await check('a canvas from before ids gets one and keeps its name, and a canvas.json that cannot be read is left alone', async () => {
  const folder = join(dataDir, 'canvases', 'flink-notes');
  const { name, createdAt } = JSON.parse(readFileSync(join(folder, 'canvas.json'), 'utf8'));
  writeFileSync(join(folder, 'canvas.json'), JSON.stringify({ name, createdAt }));
  await server.stop();
  server = await start({ DAIGRAM_DATA_DIR: dataDir });
  const listed = (await server.call('/api/canvases')).body.canvases.find(c => c.id === 'flink-notes');
  assert.match(listed.uid, /^[0-9a-f-]{36}$/);
  assert.equal(listed.name, name);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(folder, 'canvas.json'), 'utf8'))).sort(), ['createdAt', 'name', 'uid'], 'kept for next time');
  assert.equal(JSON.parse(readFileSync(join(folder, 'canvas.json'), 'utf8')).uid, listed.uid);

  await server.stop();
  writeFileSync(join(folder, 'canvas.json'), '{ not json');
  server = await start({ DAIGRAM_DATA_DIR: dataDir });
  assert.equal((await server.call('/api/canvases')).status, 200);
  assert.equal((await server.call('/c/flink-notes/api/elements')).status, 200);
  assert.equal(readFileSync(join(folder, 'canvas.json'), 'utf8'), '{ not json', 'not overwritten');
  await server.stop();
  writeFileSync(join(folder, 'canvas.json'), JSON.stringify({ name, createdAt }));
  server = await start({ DAIGRAM_DATA_DIR: dataDir });
});

await check('a canvas moves into a folder and out, keeps it across a restart, and a copy stays beside it', async () => {
  const listed = async id => (await server.call('/api/canvases')).body.canvases.find(c => c.id === id);
  const moved = await server.call('/api/canvases/flink-notes', 'PUT', { folder: '  Work ' });
  assert.equal(moved.body.canvas.folder, 'Work');
  assert.equal(moved.body.canvas.name, (await listed('flink-notes')).name, 'moving does not rename');
  assert.equal((await server.call('/api/canvases/flink-notes', 'PUT', { name: 'In work' })).body.canvas.folder, 'Work', 'renaming does not move');
  await server.stop();
  server = await start({ DAIGRAM_DATA_DIR: dataDir });
  assert.equal((await listed('flink-notes')).folder, 'Work');
  const copy = (await server.call('/api/canvases/flink-notes/duplicate', 'POST', { name: 'Folder copy' })).body.canvas;
  assert.equal(copy.folder, 'Work');
  assert.equal((await listed(copy.id)).folder, 'Work');
  for (const body of [{ folder: 7 }, { folder: 'x'.repeat(81) }, { name: 'Half done', folder: null }, {}]) {
    assert.equal((await server.call('/api/canvases/flink-notes', 'PUT', body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await listed('flink-notes')).name, 'In work', 'a refused change changes nothing');
  assert.equal((await server.call('/api/canvases/flink-notes', 'PUT', { folder: '' })).status, 200);
  assert.ok(!('folder' in (await listed('flink-notes'))));
  await server.call(`/api/canvases/${copy.id}`, 'DELETE');
});

await check('duplicating copies the scene and the comments, and the copy is independent', async () => {
  const copy = (await server.call('/api/canvases/flink-notes/duplicate', 'POST', { name: 'Flink copy' })).body.canvas;
  assert.equal(copy.id, 'flink-copy');
  assert.notEqual(copy.uid, (await server.call('/api/canvases')).body.canvases.find(c => c.id === 'flink-notes').uid, 'a copy is a canvas of its own');
  assert.deepEqual(await ids(server, '/c/flink-copy'), ['on-other']);
  await server.call('/c/flink-copy/api/elements', 'POST', rect('only-copy'));
  assert.deepEqual(await ids(server, '/c/flink-notes'), ['on-other']);
  assert.equal((await server.call('/c/flink-copy/api/comments')).body.comments.length, 1);
  assert.equal((await server.call('/api/canvases/nope/duplicate', 'POST', {})).status, 404);
});

await check('deleting moves the canvas aside, closes its tabs, and the main canvas cannot be deleted', async () => {
  const tab = new WebSocket(`ws://127.0.0.1:${server.port}/c/flink-copy`);
  const closed = new Promise(resolve => tab.on('close', resolve));
  await new Promise(resolve => tab.on('open', resolve));
  assert.equal((await server.call('/api/canvases/flink-copy', 'DELETE')).status, 200);
  assert.equal(await closed, 4410);
  assert.equal((await server.call('/c/flink-copy/api/elements')).status, 404);
  assert.ok(!(await server.call('/api/canvases')).body.canvases.some(c => c.id === 'flink-copy'));
  assert.ok(readdirSync(join(dataDir, 'canvases', '.trash')).some(name => name.startsWith('flink-copy-')));
  assert.equal((await server.call('/api/canvases/main', 'DELETE')).status, 400);
  assert.equal((await server.call('/api/canvases/nope', 'DELETE')).status, 404);
  assert.equal((await server.call('/api/canvases/nope', 'PUT', { name: 'x' })).status, 404);
});

await check('a canvas that cannot be loaded is a 500 and a refused tab, and the server keeps serving the others', async () => {
  mkdirSync(join(dataDir, 'canvases', 'bad'), { recursive: true });
  writeFileSync(join(dataDir, 'canvases', 'bad', 'canvas-state-v1.json'), '{garbage');
  assert.equal((await server.call('/c/bad/api/elements')).status, 500);
  const tab = await open(server, '/c/bad');
  assert.equal(tab.closed, 1011);
  assert.equal((await server.call('/health')).status, 200);
  assert.deepEqual(await ids(server), ['on-main']);
});

await check('a deleted canvas can be created again and take the same image', async () => {
  const file = { id: 'img-1', dataURL: 'data:image/png;base64,QQ==', mimeType: 'image/png', created: 1 };
  const picture = { ...rect('pic'), type: 'image', fileId: 'img-1', status: 'saved', scale: [1, 1] };
  const draw = async () => {
    assert.equal((await server.call('/c/again/api/files', 'POST', { files: [file] })).status, 200);
    assert.equal((await server.call('/c/again/api/elements', 'POST', picture)).status, 200);
  };
  await server.call('/api/canvases', 'POST', { name: 'again' });
  await draw();
  await server.call('/api/canvases/again', 'DELETE');
  await server.call('/api/canvases', 'POST', { name: 'again' });
  await draw();
});

await check('the CLI works on the canvas it is given, and manages canvases', async () => {
  const cli = args => new Promise(resolve => {
    const child = spawn(process.execPath, [join(dirname(serverPath), 'bin.js'), ...args], { env: { PATH: process.env.PATH, EXPRESS_SERVER_URL: server.base, DAIGRAM_NO_AUTOSTART: '1' } });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('close', code => resolve({ code, stdout, stderr }));
  });
  const added = await cli(['--canvas', 'flink-notes', 'add', '--one', JSON.stringify(rect('from-cli', 200))]);
  assert.equal(added.code, 0, added.stderr);
  assert.deepEqual(await ids(server, '/c/flink-notes'), ['from-cli', 'on-other']);
  assert.deepEqual(await ids(server), ['on-main'], 'main is untouched');
  const queried = await cli(['--canvas=flink-notes', 'query']);
  assert.deepEqual(JSON.parse(queried.stdout).map(e => e.id).sort(), ['from-cli', 'on-other']);
  assert.deepEqual(JSON.parse((await cli(['query'])).stdout).map(e => e.id), ['on-main'], 'without the flag it is main');
  const missing = await cli(['--canvas', 'nope', 'query']);
  assert.notEqual(missing.code, 0);
  assert.match(missing.stderr, /not found/);

  const created = JSON.parse((await cli(['canvases', 'create', 'From the CLI'])).stdout);
  assert.equal(created.id, 'from-the-cli');
  assert.ok(JSON.parse((await cli(['canvases', 'list'])).stdout).some(c => c.id === 'from-the-cli'));
  assert.equal(JSON.parse((await cli(['canvases', 'rename', 'from-the-cli', 'Renamed'])).stdout).name, 'Renamed');
  assert.equal(JSON.parse((await cli(['canvases', 'duplicate', 'flink-notes', 'Dup'])).stdout).id, 'dup');
  assert.deepEqual(await ids(server, '/c/dup'), ['from-cli', 'on-other']);
  assert.equal((await cli(['canvases', 'delete', 'dup'])).code, 0);
  assert.equal((await cli(['canvases', 'delete', 'main'])).code, 1);
  assert.equal((await cli(['canvases', 'delete', 'from-the-cli'])).code, 0);
  assert.equal((await cli(['canvases', 'bogus'])).code, 2);
  await server.call('/c/flink-notes/api/elements/from-cli', 'DELETE');
});

await check('an id that could reach another route is refused before any request is made', async () => {
  const cli = (args, env = {}) => new Promise(resolve => {
    const child = spawn(process.execPath, [join(dirname(serverPath), 'bin.js'), ...args], { env: { PATH: process.env.PATH, EXPRESS_SERVER_URL: server.base, DAIGRAM_NO_AUTOSTART: '1', ...env } });
    let stderr = '';
    child.stderr.on('data', d => { stderr += d; });
    child.on('close', code => resolve({ code, stderr }));
  });
  await server.call('/api/elements', 'POST', rect('keep-me'));
  for (const hostile of ['../elements/clear', '../..', 'x?', 'a/b', 'Bad_Id']) {
    const flag = await cli(['--canvas', hostile, 'query']);
    assert.equal(flag.code, 2, `--canvas ${hostile}`);
    assert.match(flag.stderr, /not a canvas id/);
    const env = await cli(['query'], { CANVAS_ID: hostile });
    assert.equal(env.code, 2, `CANVAS_ID=${hostile}`);
    for (const action of ['delete', 'rename', 'duplicate']) {
      const managed = await cli(['canvases', action, hostile, 'x']);
      assert.notEqual(managed.code, 0, `canvases ${action} ${hostile}`);
    }
  }
  assert.ok((await ids(server)).includes('keep-me'), 'nothing was wiped');
  await server.call('/api/elements/keep-me', 'DELETE');
  for (const args of [['--canvas='], ['query', '--canvas'], ['--url'], ['query', '--url=']]) {
    const result = await cli(args);
    assert.equal(result.code, 2, args.join(' '));
    assert.match(result.stderr, /needs a value|not a canvas id/);
  }
});

await check('the AI status is served on every canvas', async () => {
  assert.equal((await server.call('/c/flink-notes/api/ai/status')).status, 200);
  assert.equal((await server.call('/api/ai/status')).status, 200);
});

await server.stop();

await check('without a data directory canvases still work, in memory', async () => {
  server = await start();
  const made = (await server.call('/api/canvases', 'POST', { name: 'Scratch' })).body.canvas;
  await server.call(`/c/${made.id}/api/elements`, 'POST', rect('a'));
  assert.deepEqual(await ids(server, `/c/${made.id}`), ['a']);
  assert.deepEqual(await ids(server), []);
  assert.equal((await server.call(`/api/canvases/${made.id}/duplicate`, 'POST', {})).body.canvas.id, 'scratch-copy');
  assert.equal((await server.call(`/api/canvases/${made.id}`, 'DELETE')).status, 200);
  await server.stop();
});

rmSync(dataDir, { recursive: true, force: true });
if (failed) {
  console.log(`\n${failed} canvas check(s) failed`);
  process.exit(1);
}
console.log('\nall canvas checks passed');
