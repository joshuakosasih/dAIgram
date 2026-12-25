#!/usr/bin/env node
// Read-only request checks — loopback only, no external network.
// Run after `npm run build:server`: node scripts/check-read-only.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';
import { freePort } from './lib/free-port.mjs';

const failures = [];
async function check(name, fn) {
  try { await fn(); process.stdout.write(`ok   ${name}\n`); }
  catch (error) { failures.push(name); process.stdout.write(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 6).join('\n     ') ?? error.message}\n`); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const RO = { 'x-daigram-read-only': '1' };

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['dist/server.js'], {
  env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: String(port), LOG_LEVEL: 'error', EXPRESS_SERVER_URL: base, DAIGRAM_TUTORIAL: 'off', DAIGRAM_WATERMARK: 'Set by the host' }, stdio: 'ignore',
});
const exited = new Promise(resolve => child.on('exit', resolve));
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
  await sleep(250);
}
const request = (path, method = 'GET', body, headers = {}) =>
  fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const json = async (...args) => (await request(...args)).json();

const socket = async (path, headers) => {
  const ws = new WebSocket(`${base.replace('http', 'ws')}${path}`, { headers });
  const messages = [];
  ws.on('message', raw => messages.push(JSON.parse(raw.toString())));
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  await sleep(150);
  return { ws, messages, types: () => messages.map(m => m.type) };
};

const rect = { id: 'box', type: 'rectangle', x: 0, y: 0, width: 100, height: 60 };
const dataURL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
await request('/api/elements', 'POST', rect);
await request('/api/elements', 'POST', { id: 'pic', type: 'image', x: 200, y: 0, width: 10, height: 10, fileId: 'shown' });
await request('/api/files', 'POST', { files: [{ id: 'shown', dataURL }, { id: 'removed', dataURL }] });
await request('/api/comments', 'POST', { text: 'private note', x: 1, y: 1 });
await request('/api/snapshots', 'POST', { name: 'before' });
await request('/api/canvases', 'POST', { name: 'Other' });

const state = async () => JSON.stringify([
  (await json('/api/elements')).elements, (await json('/api/files')).files, (await json('/api/comments')).comments,
  (await json('/api/snapshots')).snapshots, (await json('/api/canvases')).canvases, (await json('/c/other/api/elements')).elements,
]);
const before = await state();

await check('every route of the server but the listed reads refuses a read-only request, on any canvas', async () => {
  const { default: app } = await import(new URL('../dist/server.js', import.meta.url));
  const routes = [];
  const walk = (stack, prefix) => {
    for (const layer of stack) {
      if (layer.route) {
        const methods = layer.route.methods._all ? ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'] : Object.keys(layer.route.methods).map(m => m.toUpperCase());
        for (const method of methods) routes.push([method, `${prefix}${layer.route.path}`.replace(/(.)\/$/, '$1').replace(/:\w+/g, 'box')]);
      } else if (layer.handle.stack) {
        const mount = layer.regexp.source.replace('^\\', '').replace('\\/?(?=\\/|$)', '').replace(/\\\//g, '/');
        walk(layer.handle.stack, mount);
      }
    }
  };
  walk(app._router.stack, '');
  assert.ok(routes.length > 40 && routes.some(([, p]) => p === '/api/ai/runs') && routes.some(([, p]) => p === '/mcp'), `routes found: ${routes.length}`);
  const open = new Set(['GET /', 'GET /api/mode', 'GET /api/elements', 'GET /api/files', 'GET /api/evidence', 'GET /api/nav', 'GET /api/export/options', 'POST /api/export/image']);
  // Ones no route answers, and other spellings Express would still route.
  routes.push(['POST', '/api/anything-new'], ['GET', '/api/elements/'], ['GET', '/API/COMMENTS'], ['DELETE', '/api/elements/clear/'], ['POST', '/MCP/']);
  for (const [method, path] of routes) {
    if (open.has(`${method} ${path}`)) continue;
    for (const prefix of ['', '/c/other', '/C/main']) {
      const res = await request(prefix + path, method, method === 'GET' ? undefined : {}, RO);
      assert.equal(res.status, 403, `${method} ${prefix}${path}`);
    }
  }
  assert.equal(await state(), before, 'nothing changed');
});

await check('any value of the header counts, and the listed reads answer', async () => {
  for (const value of ['', '0', 'false']) assert.equal((await request('/api/elements', 'DELETE', undefined, { 'x-daigram-read-only': value })).status, 403);
  assert.equal((await request('/api/elements', 'POST', rect, RO)).status, 403);
  assert.equal((await json('/api/mode', 'GET', undefined, RO)).readOnly, true);
  assert.equal((await json('/c/main/api/mode')).readOnly, false);
  assert.equal((await json('/api/elements', 'GET', undefined, RO)).elements.length, 2);
  assert.equal((await request('/', 'HEAD', undefined, RO)).status === 403, false);
  assert.deepEqual(Object.keys((await json('/api/files', 'GET', undefined, RO)).files), ['shown'], 'a removed picture is not handed out');
  assert.deepEqual(Object.keys((await json('/api/files')).files).sort(), ['removed', 'shown']);
});

await check('a read-only export is drawn by the server, never by a tab, at the default padding', async () => {
  const editor = await socket('/', {});
  const image = await json('/api/export/image', 'POST', { format: 'png', renderer: 'browser', padding: 1e9 }, RO);
  assert.equal(image.success, true, image.error);
  assert.equal(image.renderer, 'node');
  assert.ok(image.width < 1000, `width ${image.width}`);
  assert.ok(!editor.types().includes('export_image_request'));
  editor.ws.close();
});

await check('a viewer cannot change or drop the configured watermark, an editor can', async () => {
  const picture = async (body, headers) => (await json('/api/export/image', 'POST', { format: 'svg', renderer: 'node', ...body }, headers)).data;
  for (const watermark of ['', 'Mine']) assert.ok((await picture({ watermark }, RO)).includes('>Set by the host</text>'));
  assert.ok((await picture({ watermark: 'Mine' })).includes('>Mine</text>'));
  assert.ok(!(await picture({ watermark: '' })).includes('text-anchor="end"'));
  assert.deepEqual(await json('/api/export/options', 'GET', undefined, RO), { success: true, watermark: 'Set by the host', fixed: true });
  assert.equal((await request('/api/export/image', 'POST', { format: 'png', watermark: 'x'.repeat(201) })).status, 400);
  assert.equal((await request('/api/export/image', 'POST', { format: 'png', renderer: 'browser', embedScene: true })).status, 503);
});

await check('a read-only tab follows the scene, edits synced by another tab included, and is told nothing else', async () => {
  const viewer = await socket('/c/main', RO);
  const editor = await socket('/c/main', {});
  assert.deepEqual(Object.keys(viewer.messages[0].files), ['shown']);
  // It answers no export or viewport request, so to those no tab is open.
  editor.ws.close();
  await sleep(100);
  assert.equal((await request('/api/export/image', 'POST', { format: 'png', renderer: 'browser' })).status, 503);
  assert.equal((await request('/api/viewport', 'POST', { scrollToContent: true })).status, 503);
  assert.equal((await json('/health')).renderers.browser, 0);

  viewer.ws.send(JSON.stringify({ type: 'selection_updated', selectedElementIds: ['box'] }));
  await sleep(100);
  assert.deepEqual((await json('/api/selection')).selectedElementIds, []);

  viewer.messages.length = 0;
  await request('/api/elements/box', 'PUT', { x: 5 });
  await request('/api/comments', 'POST', { text: 'another', x: 1, y: 1 });
  await request('/api/elements/select', 'POST', { ids: ['box'] });
  await request('/api/elements/sync', 'POST', { elements: [{ ...rect, x: 42 }] });
  await sleep(200);
  assert.deepEqual(viewer.types(), ['element_updated', 'elements_synced']);
  assert.equal(viewer.messages[1].elements[0].x, 42);
  viewer.ws.close();
});

await check('a viewer is given nothing deleted, and a deletion by update still takes the element off its page', async () => {
  await request('/api/elements', 'POST', { ...rect, id: 'gone', isDeleted: true });
  const viewer = await socket('/', RO);
  const ids = list => list.map(e => e.id);
  assert.ok(!ids(viewer.messages[0].elements).includes('gone'));
  assert.ok(!ids((await json('/api/elements', 'GET', undefined, RO)).elements).includes('gone'));
  assert.ok(ids((await json('/api/elements')).elements).includes('gone'));
  viewer.messages.length = 0;
  await request('/api/elements/batch', 'POST', { elements: [{ ...rect, id: 'kept' }, { ...rect, id: 'gone', isDeleted: true }] });
  await request('/api/elements/kept', 'PUT', { isDeleted: true });
  await sleep(200);
  assert.deepEqual(viewer.messages.map(m => [m.type, m.elementId ?? ids(m.elements)]), [['elements_batch_created', ['kept']], ['element_deleted', 'gone'], ['element_deleted', 'kept']]);
  viewer.ws.close();
});

await check('a save is sent to a viewer with nothing deleted in it, and without who made it', async () => {
  const viewer = await socket('/', RO);
  viewer.messages.length = 0;
  await request('/api/elements/sync', 'POST', { from: 'tab', changes: { upserts: [{ element: { ...rect, id: 'kept2' } }, { element: { ...rect, id: 'hidden', isDeleted: true } }], deletes: [] } });
  await sleep(200);
  const [message] = viewer.messages;
  assert.equal(message.type, 'elements_synced');
  assert.ok(!('from' in message));
  assert.deepEqual(message.elements.map(e => e.id), ['kept2']);
  assert.ok(message.deletedIds.includes('hidden'));
  assert.ok(!message.order.includes('hidden') && !message.order.includes('gone') && message.order.includes('kept2'));
  viewer.ws.close();
});

await check('a viewer is sent an added file only while the scene shows it', async () => {
  const viewer = await socket('/', RO);
  await request('/api/elements', 'POST', { id: 'late', type: 'image', x: 0, y: 100, width: 10, height: 10, fileId: 'later' });
  viewer.messages.length = 0;
  await request('/api/files', 'POST', { files: [{ id: 'unused', dataURL }] });
  await request('/api/files', 'POST', { files: [{ id: 'later', dataURL }, { id: 'spare', dataURL }] });
  await sleep(200);
  assert.deepEqual(viewer.messages.map(m => [m.type, m.files.map(f => f.id)]), [['files_added', ['later']]]);
  viewer.ws.close();
});

await check('a viewer that stops reading is cut off once too much is waiting for it, and an editor is not', async () => {
  const viewer = await socket('/c/main', RO);
  const editor = await socket('/c/main', {});
  viewer.ws._socket.pause();
  const clients = async () => (await json('/health')).websocket_clients;
  const elements = Array.from({ length: 2000 }, (_, i) => ({ ...rect, id: `bulk${i}`, customData: { note: 'n'.repeat(2000) } }));
  for (let i = 0; i < 30 && await clients() === 2; i++) await request('/api/elements/sync', 'POST', { elements });
  assert.equal(await clients(), 1);
  assert.equal(editor.ws.readyState, WebSocket.OPEN);
  viewer.ws.terminate();
  editor.ws.close();
});

await check('a viewer still reading a scene larger than the backlog limit is not cut off by an edit', async () => {
  for (let b = 0; b < 8; b++) {
    const elements = Array.from({ length: 2000 }, (_, i) => ({ ...rect, id: `big${b}-${i}`, customData: { note: 'n'.repeat(2000) } }));
    assert.equal((await request('/c/other/api/elements/batch', 'POST', { elements })).status, 200);
  }
  const viewer = new WebSocket(`${base.replace('http', 'ws')}/c/other`, { headers: RO });
  const types = [];
  viewer.on('message', raw => types.push(JSON.parse(raw.toString()).type));
  await new Promise((resolve, reject) => { viewer.once('open', resolve); viewer.once('error', reject); });
  viewer._socket.pause();
  await sleep(300);
  for (const x of [1, 2]) await request('/c/other/api/elements/big0-0', 'PUT', { x });
  // A little at a time, with an edit while most of the scene is still to come.
  for (let i = 0; i < 1000 && types.filter(type => type === 'element_updated').length < 3; i++) {
    viewer._socket.resume();
    await sleep(5);
    viewer._socket.pause();
    await sleep(20);
    if (i === 3) await request('/c/other/api/elements/big0-0', 'PUT', { x: 3 });
    assert.equal(viewer.readyState, WebSocket.OPEN);
  }
  assert.deepEqual(types, ['initial_elements', 'sync_status', 'element_updated', 'element_updated', 'element_updated']);
  viewer.terminate();
});

child.kill('SIGTERM');
await exited;
if (failures.length) {
  process.stdout.write(`\n${failures.length} check(s) failed\n`);
  process.exit(1);
}
process.stdout.write('\nall read-only checks passed\n');
