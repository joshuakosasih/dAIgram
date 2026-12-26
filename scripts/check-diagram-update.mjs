#!/usr/bin/env node
// update_diagram: a drawn diagram is changed by saying what to add, change and remove, and what is there does not move.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { placeNode } from '../dist/core/diagram-update.js';
import { freePort } from './lib/free-port.mjs';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

// ---- where a new node goes ----
const box = (x, y, width = 100, height = 60) => ({ x, y, width, height });
await check('a node after another goes below it when the diagram flows down, and to its right when it flows right', () => {
  const anchor = { box: box(200, 100), after: true };
  assert.deepEqual(placeNode({ width: 100, height: 60 }, { anchors: [anchor], direction: 'down', obstacles: [anchor.box] }), { x: 200, y: 220 });
  assert.deepEqual(placeNode({ width: 100, height: 60 }, { anchors: [anchor], direction: 'right', obstacles: [anchor.box] }), { x: 360, y: 100 });
  assert.deepEqual(placeNode({ width: 100, height: 60 }, { anchors: [{ ...anchor, after: false }], direction: 'down', obstacles: [anchor.box] }), { x: 200, y: -20 });
});
await check('a taken spot moves the node sideways, never onto something else', () => {
  const anchor = { box: box(200, 100), after: true };
  const taken = box(200, 220);
  const at = placeNode({ width: 100, height: 60 }, { anchors: [anchor], direction: 'down', obstacles: [anchor.box, taken] });
  assert.notDeepEqual(at, { x: 200, y: 220 });
  const placed = { ...at, width: 100, height: 60 };
  assert.ok(placed.x + 100 + 30 <= taken.x || taken.x + 100 + 30 <= placed.x || placed.y + 60 + 30 <= taken.y || taken.y + 60 + 30 <= placed.y);
});
await check('with nothing to connect to the node goes to the right of everything, and a zone keeps it inside when there is room', () => {
  assert.deepEqual(placeNode({ width: 100, height: 60 }, { anchors: [], direction: 'down', obstacles: [box(0, 0), box(300, 50)] }), { x: 520, y: 0 });
  assert.deepEqual(placeNode({ width: 100, height: 60 }, { anchors: [], direction: 'down', obstacles: [] }), { x: 0, y: 0 });
  const zone = box(0, 0, 600, 600);
  const at = placeNode({ width: 100, height: 60 }, { anchors: [{ box: box(200, 100), after: true }], direction: 'down', obstacles: [box(200, 100)], within: zone });
  assert.ok(at.x >= 0 && at.y >= 0 && at.x + 100 <= 600 && at.y + 60 <= 600);
});

// ---- through the server ----
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', EXPRESS_SERVER_URL: base, ENABLE_CANVAS_SYNC: 'true' };
const child = spawn('node', [join(root, 'dist', 'server.js')], { env, stdio: 'ignore' });
const tool = async (name, args) => {
  const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  const result = JSON.parse((await res.text()).split('\n').find(l => l.startsWith('data: ')).slice(6)).result;
  if (result.isError) throw new Error(result.content[0].text);
  const text = result.content[0].text;
  const found = ['{', '['].map(c => text.indexOf(c)).filter(i => i >= 0);
  if (!found.length) return text;
  const start = Math.min(...found);
  return JSON.parse(text.slice(start, Math.max(text.lastIndexOf('}'), text.lastIndexOf(']')) + 1));
};
const scene = async () => (await (await fetch(`${base}/api/elements`)).json()).elements.filter(e => !e.isDeleted);
const clear = () => fetch(`${base}/api/elements/clear`, { method: 'DELETE' });
const cli = (...args) => {
  const run = spawnSync('node', [join(root, 'dist', 'bin.js'), ...args], { env: { ...env, DAIGRAM_NO_AUTOSTART: '1' }, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
};
const positions = elements => Object.fromEntries(elements.filter(e => e.type !== 'arrow' && !e.customData?.intent?.group).map(e => [e.id, [e.x, e.y, e.width, e.height]]));
const overlap = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const flow = {
  nodes: [{ id: 'start', kind: 'terminator', label: 'Request' }, { id: 'api', label: 'API' }, { id: 'db', kind: 'database', label: 'Database' },
    { id: 'orders', kind: 'table', label: 'orders', rows: [{ name: 'id', value: 'uuid', marker: 'PK' }] }],
  groups: [{ label: 'Backend', nodes: ['api', 'db'] }],
  edges: [{ from: 'start', to: 'api' }, { from: 'api', to: 'db', label: 'reads' }, { from: 'db', to: 'orders', style: 'dashed' }],
};
const fresh = async () => { await clear(); await tool('layout_diagram', flow); };

try {
  const deadline = Date.now() + 20000;
  for (;;) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('the server did not start');
    await new Promise(r => setTimeout(r, 100));
  }

  await check('a node added after another appears beside it with its arrow, and nothing that was there moves', async () => {
    await fresh();
    const before = positions(await scene());
    const result = await tool('update_diagram', { add: { nodes: [{ id: 'cache', label: 'Cache' }], edges: [{ from: 'API', to: 'cache', label: 'miss' }] } });
    assert.deepEqual(result.summary, ['Added "Cache"', 'Connected "API" → "Cache" ("miss")']);
    const after = await scene();
    for (const [id, at] of Object.entries(before)) assert.deepEqual(positions(after)[id], at, `${id} moved`);
    const zone = after.find(e => e.customData?.intent?.group);
    assert.ok(after.find(e => e.id === 'cache').x >= zone.x && zone.x + zone.width >= after.find(e => e.id === 'cache').x + after.find(e => e.id === 'cache').width, 'the group holds the new node');
    const extracted = await tool('extract_diagram', {});
    assert.ok(extracted.nodes.some(n => n.id === 'cache' && n.label === 'Cache'));
    assert.ok(extracted.edges.some(e => e.from === 'api' && e.to === 'cache' && e.label === 'miss'));
    assert.deepEqual(extracted.warnings, []);
    const cache = after.find(e => e.id === 'cache');
    assert.equal(cache.customData.intent.kind, 'box');
    const others = after.filter(e => e.type !== 'arrow' && e.type !== 'text' && e.id !== 'cache' && !e.customData?.intent?.group && !e.containerId);
    for (const other of others) assert.ok(!overlap(cache, other), `overlaps ${other.id}`);
  });

  await check('a node added to a busy shape is not put on the arrows that already reach it', async () => {
    await clear();
    const ids = ['web', 'cli', 'mcp', 'api', 'layout', 'state', 'render'];
    await tool('layout_diagram', { direction: 'down', nodes: ids.map(id => ({ id, label: id })),
      edges: [['web', 'api'], ['cli', 'api'], ['mcp', 'api'], ['api', 'layout'], ['api', 'state'], ['api', 'render']].map(([from, to]) => ({ from, to })) });
    await tool('update_diagram', { add: { nodes: [{ id: 'cache', label: 'Cache' }], edges: [{ from: 'api', to: 'cache' }] } });
    const after = await scene();
    const cache = after.find(e => e.id === 'cache');
    const crossed = after.filter(e => e.type === 'arrow' && e.endBinding?.elementId !== 'cache' && e.end?.id !== 'cache' && e.points.slice(1).some((p, i) => {
      const [a, b] = [e.points[i], p].map(([px, py]) => [e.x + px, e.y + py]);
      return Math.max(a[0], b[0]) > cache.x && Math.min(a[0], b[0]) < cache.x + cache.width && Math.max(a[1], b[1]) > cache.y && Math.min(a[1], b[1]) < cache.y + cache.height;
    }));
    assert.deepEqual(crossed.map(e => e.id), [], 'an arrow runs through the new node');
  });

  await check('a slanted arrow across the canvas does not push a new node far away', async () => {
    await clear();
    await tool('layout_diagram', { direction: 'down', nodes: [{ id: 'api', label: 'API' }, { id: 'db', label: 'DB' }], edges: [{ from: 'api', to: 'db' }] });
    const api = (await scene()).find(e => e.id === 'api');
    await fetch(`${base}/api/elements`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'slant', type: 'arrow', x: api.x - 500, y: api.y - 500, width: 2000, height: 2000, points: [[0, 0], [2000, 2000]] }) });
    await tool('update_diagram', { add: { nodes: [{ id: 'cache', label: 'Cache' }], edges: [{ from: 'api', to: 'cache' }] } });
    const cache = (await scene()).find(e => e.id === 'cache');
    assert.ok(Math.hypot(cache.x - api.x, cache.y - api.y) < 600, `placed ${Math.round(Math.hypot(cache.x - api.x, cache.y - api.y))} px away`);
  });

  await check('a node added between two others joins both, and the old arrow stays unless it is removed', async () => {
    await fresh();
    const result = await tool('update_diagram', {
      add: { nodes: [{ id: 'cache', label: 'Cache', kind: 'database' }], edges: [{ from: 'api', to: 'cache' }, { from: 'cache', to: 'db' }] },
      remove: { edges: [{ from: 'api', to: 'db' }] },
    });
    assert.ok(result.snapshot, 'what is removed is saved first');
    const got = await tool('extract_diagram', {});
    assert.deepEqual(got.edges.map(e => `${e.from}>${e.to}`).sort(), ['api>cache', 'cache>db', 'db>orders', 'start>api']);
    const kept = await tool('update_diagram', { add: { nodes: [{ id: 'q', label: 'Queue' }], edges: [{ from: 'api', to: 'q' }] } });
    assert.ok(!kept.snapshot, 'adding alone makes no snapshot');
  });

  await check('a new node joins the group of the node it connects to, and the group grows to hold it', async () => {
    await fresh();
    const zoneOf = async () => (await scene()).find(e => e.customData?.intent?.group);
    await tool('update_diagram', { add: { nodes: [{ id: 'cache', label: 'Cache' }, { id: 'queue', label: 'Queue' }], edges: [{ from: 'api', to: 'cache' }, { from: 'cache', to: 'queue' }] } });
    const zone = await zoneOf();
    const got = await tool('extract_diagram', {});
    const backend = got.groups.find(g => g.label === 'Backend');
    assert.deepEqual([...backend.nodes].sort(), ['api', 'cache', 'db', 'queue']);
    for (const id of ['cache', 'queue']) {
      const node = (await scene()).find(e => e.id === id);
      assert.ok(node.x >= zone.x && node.y >= zone.y && node.x + node.width <= zone.x + zone.width && node.y + node.height <= zone.y + zone.height, `${id} is inside the zone`);
    }
  });

  await check('a node can be put in a named group, and an unknown group is a warning', async () => {
    await fresh();
    const out = await tool('update_diagram', { add: { nodes: [{ id: 'x', label: 'X', group: 'nowhere' }] } });
    assert.ok(out.warnings.some(w => /no group "nowhere"/.test(w)));
    const named = await tool('update_diagram', { add: { nodes: [{ id: 'y', label: 'Y', group: 'backend' }] } });
    assert.ok(!named.warnings);
    assert.ok((await tool('extract_diagram', {})).groups[0].nodes.includes('y'));
  });

  await check('a label and a colour are changed in place, for a box, a card and an arrow', async () => {
    await fresh();
    const before = positions(await scene());
    await tool('update_diagram', {
      change: { nodes: [{ node: 'Database', label: 'Primary database', color: 'green' }, { node: 'orders', label: 'orders (v2)', color: 'red' }], edges: [{ from: 'api', to: 'db', label: 'queries', style: 'dotted' }] },
    });
    const got = await tool('extract_diagram', {});
    assert.equal(got.nodes.find(n => n.id === 'db').label, 'Primary database');
    assert.equal(got.nodes.find(n => n.id === 'orders').label, 'orders (v2)');
    assert.deepEqual([got.edges.find(e => e.from === 'api').label, got.edges.find(e => e.from === 'api').style], ['queries', 'dotted']);
    const after = await scene();
    assert.equal(after.find(e => e.id === 'db:lid').strokeColor, '#2f9e44', 'a database is a cylinder, whose colour is in its pieces');
    assert.equal(after.find(e => e.id === 'orders').strokeColor, '#e03131');
    for (const id of ['start', 'api', 'orders']) assert.deepEqual(positions(after)[id].slice(0, 2), before[id].slice(0, 2), `${id} moved`);
  });

  await check('a label saved by the browser as its own text element is changed there, not copied beside it', async () => {
    await clear();
    const shape = (id, x, text) => [
      { id, type: 'rectangle', x, y: 0, width: 140, height: 60, boundElements: [{ id: `t-${id}`, type: 'text' }] },
      { id: `t-${id}`, type: 'text', x: x + 10, y: 20, width: 100, height: 20, text, originalText: text, containerId: id },
    ];
    await fetch(`${base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: [...shape('p', 0, 'Producer'), ...shape('c', 300, 'Consumer')] }) });
    const texts = async () => (await scene()).filter(e => e.type === 'text').map(e => e.text).sort();
    await tool('update_diagram', { change: { nodes: [{ node: 'Producer', label: 'Writer' }] } });
    assert.deepEqual(await texts(), ['Consumer', 'Writer']);
    assert.equal((await tool('extract_diagram', {})).nodes.find(n => n.id === 'p').label, 'Writer');
  });

  await check('removing a node removes its arrows and its card parts, and the snapshot brings them back', async () => {
    await fresh();
    const count = (await scene()).length;
    const out = await tool('update_diagram', { remove: { nodes: ['Database', 'orders'] } });
    assert.match(out.summary[0], /Removed "Database" and its 2 arrows/);
    const left = await tool('extract_diagram', {});
    assert.deepEqual(left.nodes.map(n => n.id).sort(), ['api', 'start']);
    assert.deepEqual(left.warnings, [], 'no arrow is left hanging');
    assert.ok((await scene()).length < count);
    await tool('restore_snapshot', { name: out.snapshot });
    assert.equal((await tool('extract_diagram', {})).nodes.length, 4);
  });

  await check('a dry run says what would be done and changes nothing', async () => {
    await fresh();
    const before = JSON.stringify(await scene());
    const out = await tool('update_diagram', { dryRun: true, add: { nodes: [{ id: 'z', label: 'Z' }], edges: [{ from: 'api', to: 'z' }] }, remove: { nodes: ['start'] }, change: { nodes: [{ node: 'api', label: 'Gateway' }] } });
    assert.equal(out.dryRun, true);
    assert.equal(out.summary.length, 4);
    assert.equal(JSON.stringify(await scene()), before);
    assert.deepEqual(cli('update-diagram', '--dry-run', (() => { const dir = mkdtempSync(join(tmpdir(), 'update-')); writeFileSync(join(dir, 'c.json'), JSON.stringify({ remove: { nodes: ['api'] } })); return join(dir, 'c.json'); })()).dryRun, true);
  });

  await check('a request that cannot be done is refused with what is there, and changes nothing', async () => {
    await fresh();
    const before = JSON.stringify(await scene());
    const refused = async (args, pattern) => { await assert.rejects(tool('update_diagram', args), pattern); assert.equal(JSON.stringify(await scene()), before); };
    await refused({ change: { nodes: [{ node: 'Cache', label: 'x' }] } }, /no node "Cache".*start \("Request"\)/);
    await refused({ add: { nodes: [{ id: 'api', label: 'Another' }] } }, /already used on the canvas \("API"\)/);
    await refused({ remove: { edges: [{ from: 'db', to: 'api' }] } }, /no arrow from "Database" to "API" \(there is one the other way/);
    await refused({ remove: { nodes: ['api'] }, add: { edges: [{ from: 'api', to: 'start' }] } }, /being removed in the same request/);
    await refused({}, /Nothing to do/);
    await tool('update_diagram', { add: { nodes: [{ id: 'api2', label: 'API' }] } });
    await assert.rejects(tool('update_diagram', { change: { nodes: [{ node: 'API', label: 'x' }] } }), /more than one node/);
  });

  await check('a change that clashes with itself is refused up front, and an arrow removed and added again is added', async () => {
    await fresh();
    const before = JSON.stringify(await scene());
    const refused = async (args, pattern) => { await assert.rejects(tool('update_diagram', args), pattern); assert.equal(JSON.stringify(await scene()), before); };
    await refused({ remove: { edges: [{ from: 'api', to: 'db' }] }, change: { edges: [{ from: 'api', to: 'db', label: 'x' }] } }, /being removed in the same request/);
    await refused({ add: { nodes: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] } }, /given to two new nodes/);
    await refused({ add: { nodes: [{ id: 'x', kind: 'table', label: 'x', rows: [] }, { id: 'x-header', label: 'clash' }] } }, /already used|two new nodes/);
    const swapped = await tool('update_diagram', { remove: { edges: [{ from: 'api', to: 'db' }] }, add: { edges: [{ from: 'api', to: 'db', label: 'writes', style: 'dashed' }] } });
    assert.ok(!swapped.warnings, JSON.stringify(swapped.warnings));
    const edge = (await tool('extract_diagram', {})).edges.find(e => e.from === 'api' && e.to === 'db');
    assert.deepEqual([edge.label, edge.style], ['writes', 'dashed']);
  });

  await check('a node put in a group with nothing to connect to goes inside the group, which keeps its size when there is room', async () => {
    await fresh();
    const zone = (await scene()).find(e => e.customData?.intent?.group);
    await tool('update_diagram', { add: { nodes: [{ id: 'lone', label: 'Lone', group: 'Backend' }] } });
    const lone = (await scene()).find(e => e.id === 'lone');
    const after = (await scene()).find(e => e.id === zone.id);
    assert.ok(lone.x >= after.x && lone.y >= after.y && lone.x + lone.width <= after.x + after.width && lone.y + lone.height <= after.y + after.height);
    assert.ok(after.width < zone.width * 3, 'the group did not stretch across the canvas');
  });

  await check('the title of a group that grows up or left stays in its top corner, clear of the new node', async () => {
    for (const direction of ['down', 'right']) {
      await clear();
      const { shapes } = await tool('layout_diagram', { direction, nodes: [{ id: 'api', label: 'API' }, { id: 'w', label: 'Worker' }], groups: [{ label: 'Backend', nodes: ['api', 'w'] }], edges: [{ from: 'api', to: 'w' }] });
      const parts = async () => { const els = await scene(); return [els.find(e => e.customData?.intent?.group && e.type === 'rectangle'), els.find(e => e.type === 'text' && e.customData?.intent?.group), els.find(e => e.id === 'cache')]; };
      const [before, titleBefore] = await parts();
      await tool('update_diagram', { add: { nodes: [{ id: 'cache', label: 'Cache', group: 'Backend' }], edges: [{ from: 'cache', to: shapes.api }] } });
      const [zone, title, cache] = await parts();
      assert.ok(zone.x < before.x || zone.y < before.y, `${direction}: the group grew up or left`);
      assert.deepEqual([title.x - zone.x, title.y - zone.y], [titleBefore.x - before.x, titleBefore.y - before.y], direction);
      assert.ok(!overlap(title, cache), `${direction}: the title is clear of the new node`);
    }
  });

  await check('a mind map grows outward, in the colour of its branch, with straight lines', async () => {
    await clear();
    const { shapes } = await tool('layout_diagram', { type: 'mindmap', nodes: [{ id: 'app', label: 'App' }, { id: 'draw', label: 'Draw' }, { id: 'share', label: 'Share' }, { id: 'png', label: 'PNG' }],
      edges: [{ from: 'app', to: 'draw' }, { from: 'app', to: 'share' }, { from: 'share', to: 'png' }] });
    const before = positions(await scene());
    await tool('update_diagram', { add: { nodes: [{ id: 'svg', label: 'SVG' }, { id: 'ai', label: 'AI' }, { id: 'chat', label: 'Chat' }], edges: [{ from: 'share', to: 'svg', style: 'dashed' }, { from: 'app', to: 'ai' }, { from: 'ai', to: 'chat' }] } });
    const els = await scene();
    const at = id => els.find(e => e.id === id);
    const centre = at(shapes.app);
    const far = e => Math.hypot(e.x + e.width / 2 - centre.x - centre.width / 2, e.y + e.height / 2 - centre.y - centre.height / 2);
    assert.equal(at('svg').strokeColor, at(shapes.share).strokeColor);
    assert.equal(at('svg').strokeStyle, 'dashed');
    assert.ok(![at(shapes.draw).strokeColor, at(shapes.share).strokeColor].includes(at('ai').strokeColor), 'a new branch takes the next colour');
    assert.equal(at('chat').strokeColor, at('ai').strokeColor);
    assert.ok(far(at('svg')) > far(at(shapes.share)) && far(at('chat')) > far(at('ai')), 'further out than the parent');
    assert.ok(els.filter(e => e.type === 'arrow').every(e => !e.elbowed));
    const boxes = els.filter(e => ['rectangle', 'ellipse'].includes(e.type));
    for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) assert.ok(!overlap(a, b), `${a.id} covers ${b.id}`);
    for (const [id, box] of Object.entries(before)) if (at(id).type !== 'text') assert.deepEqual(positions(els)[id], box, `${id} did not move`);
  });
  await check('items added to a full fan cover nothing', async () => {
    await clear();
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `f${i}`, label: `Feature number ${i}` }));
    await tool('layout_diagram', { type: 'mindmap', nodes: [{ id: 'app' }, { id: 'big' }, ...many], edges: [{ from: 'app', to: 'big' }, ...many.map(n => ({ from: 'big', to: n.id }))] });
    const late = ['a', 'b', 'c', 'd'].map(id => ({ id: `late-${id}`, label: `Added later ${id}` }));
    await tool('update_diagram', { add: { nodes: late, edges: late.map(n => ({ from: 'big', to: n.id })) } });
    const boxes = (await scene()).filter(e => ['rectangle', 'ellipse'].includes(e.type));
    for (const [i, one] of boxes.entries()) for (const other of boxes.slice(i + 1)) assert.ok(!overlap(one, other), `${one.id} covers ${other.id}`);
  });
  await check('a mind map on the canvas leaves a flow diagram beside it alone', async () => {
    await clear();
    await tool('layout_diagram', { direction: 'right', nodes: [{ id: 'web' }, { id: 'api' }], edges: [{ from: 'web', to: 'api' }] });
    await tool('layout_diagram', { type: 'mindmap', nodes: [{ id: 'idea' }, { id: 'twig' }], edges: [{ from: 'idea', to: 'twig' }] });
    await tool('update_diagram', { add: { nodes: [{ id: 'cache' }], edges: [{ from: 'api', to: 'cache', style: 'dashed' }] } });
    const all = await scene();
    const at = id => all.find(e => e.id === id);
    const arrow = all.find(e => e.type === 'arrow' && (e.end?.id ?? e.endBinding?.elementId) === 'cache');
    assert.ok(at('cache').x > at('api').x + at('api').width, 'the flow goes on to the right');
    assert.equal(at('cache').strokeStyle ?? 'solid', 'solid');
    assert.ok(!at('cache').customData?.intent?.mindmap && arrow.elbowed);
  });
  await check('a map on a frame grows inside it, and a branch keeps its colour under a database', async () => {
    await clear();
    await tool('create_element', { id: 'fr', type: 'frame', x: 0, y: 0, width: 400, height: 300, text: 'Map' });
    await tool('layout_diagram', { type: 'mindmap', frame: 'fr', nodes: [{ id: 'app' }, { id: 'store', kind: 'database', color: 'purple' }], edges: [{ from: 'app', to: 'store' }] });
    const branches = Array.from({ length: 8 }, (_, i) => ({ id: `z${i}` }));
    await tool('update_diagram', { frame: 'fr', add: { nodes: [{ id: 'under' }, ...branches], edges: [{ from: 'store', to: 'under' }, ...branches.map(n => ({ from: 'app', to: n.id }))] } });
    const all = await scene();
    const frame = all.find(e => e.id === 'fr');
    for (const node of all.filter(e => /^z|under/.test(e.id) && e.type === 'rectangle')) assert.ok(node.x >= frame.x && node.y >= frame.y, `${node.id} at ${node.x},${node.y}`);
    assert.equal(all.find(e => e.id === 'under').strokeColor, all.find(e => e.type === 'arrow' && (e.end?.id ?? e.endBinding?.elementId) === 'store').strokeColor);
  });
  await check('a map whose centre was deleted can still be added to', async () => {
    await clear();
    await tool('layout_diagram', { type: 'mindmap', nodes: [{ id: 'app' }, { id: 'draw' }, { id: 'pen' }], edges: [{ from: 'app', to: 'draw' }, { from: 'draw', to: 'pen' }] });
    await tool('update_diagram', { remove: { nodes: ['app'] } });
    await tool('update_diagram', { add: { nodes: [{ id: 'q' }], edges: [{ from: 'draw', to: 'q' }] } });
    assert.ok((await scene()).some(e => e.id === 'q'));
  });
  await check('a second drawing keeps its group title when the first one grows', async () => {
    await clear();
    const draw = idPrefix => tool('layout_diagram', { idPrefix, nodes: [{ id: 'api', label: `API ${idPrefix}` }], groups: [{ label: `Zone ${idPrefix}`, nodes: ['api'] }] });
    await draw('a-');
    await draw('b-');
    const title = async () => (await scene()).find(e => e.type === 'text' && e.text === 'Zone b-');
    const before = await title();
    await tool('update_diagram', { add: { nodes: [{ id: 'cache', label: 'Cache', group: 'Zone a-' }], edges: [{ from: 'cache', to: 'API a-' }] } });
    const after = await title();
    assert.deepEqual([after.x, after.y], [before.x, before.y]);
  });

  await check('a group around another group grows with it', async () => {
    await clear();
    const rect = (id, x, y, w, h, customData) => ({ id, type: 'rectangle', x, y, width: w, height: h, customData });
    const label = (id, x, y, text) => ({ id: `t-${id}`, type: 'text', x: x + 8, y: y + 8, width: 60, height: 20, text, originalText: text, containerId: id });
    await fetch(`${base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: [
      rect('outer', 0, 0, 500, 400, { intent: { group: 'outer' } }), { id: 'outer-title', type: 'text', x: 10, y: 8, width: 80, height: 20, text: 'Outer', originalText: 'Outer', customData: { intent: { part: 'label', group: 'outer' } } },
      rect('inner', 40, 60, 300, 200, { intent: { group: 'inner' } }), { id: 'inner-title', type: 'text', x: 50, y: 68, width: 80, height: 20, text: 'Inner', originalText: 'Inner', customData: { intent: { part: 'label', group: 'inner' } } },
      rect('n1', 80, 120, 120, 60, { intent: { id: 'n1', kind: 'box' } }), label('n1', 80, 120, 'One'),
    ] }) });
    await tool('update_diagram', { add: { nodes: [{ id: 'n2', label: 'Two' }, { id: 'n3', label: 'Three' }, { id: 'n4', label: 'Four' }], edges: [{ from: 'n1', to: 'n2' }, { from: 'n2', to: 'n3' }, { from: 'n3', to: 'n4' }] } });
    const els = await scene();
    const [outer, inner] = ['outer', 'inner'].map(id => els.find(e => e.id === id));
    for (const e of els.filter(x => ['n2', 'n3', 'n4'].includes(x.id))) {
      assert.ok(e.x >= inner.x && e.y >= inner.y && e.x + e.width <= inner.x + inner.width && e.y + e.height <= inner.y + inner.height, `${e.id} is in the inner group`);
    }
    assert.ok(outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height, 'the outer group still holds the inner one');
  });

  await check('on a frame it changes only what is on that frame, and the new shapes are on it', async () => {
    await clear();
    await tool('add_frame', { name: 'Alpha', width: 900, height: 500 });
    await tool('layout_diagram', { nodes: [{ id: 'one', label: 'One' }, { id: 'two', label: 'Two' }], edges: [{ from: 'one', to: 'two' }], frame: 'Alpha' });
    await tool('layout_diagram', { nodes: [{ id: 'outside', label: 'Outside' }], idPrefix: 'o-' });
    await tool('update_diagram', { frame: 'Alpha', add: { nodes: [{ id: 'three', label: 'Three' }], edges: [{ from: 'two', to: 'three' }] } });
    const frame = (await scene()).find(e => e.type === 'frame');
    assert.equal((await scene()).find(e => e.id === 'three').frameId, frame.id);
    await assert.rejects(tool('update_diagram', { frame: 'Alpha', change: { nodes: [{ node: 'Outside', label: 'x' }] } }), /no node "Outside"/);
    await tool('create_element', { id: 'from-outside', type: 'arrow', x: 0, y: 0, startElementId: 'o-outside', endElementId: 'two' });
    await assert.rejects(tool('update_diagram', { frame: 'Alpha', remove: { nodes: ['Two'] } }), /not on this frame/);
    assert.ok((await scene()).some(e => e.id === 'two'), 'nothing was removed');
  });

  await check('a node added upstream of the top node of a frame stays inside the frame instead of above its corner', async () => {
    await clear();
    await tool('add_frame', { name: 'Work', width: 900, height: 600 });
    await tool('layout_diagram', { nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], edges: [{ from: 'a', to: 'b' }], frame: 'Work' });
    await tool('update_diagram', { frame: 'Work', add: { nodes: [{ id: 'up', label: 'Upstream' }], edges: [{ from: 'up', to: 'a' }] } });
    const frame = (await scene()).find(e => e.type === 'frame');
    const up = (await scene()).find(e => e.id === 'up');
    assert.ok(up.x >= frame.x && up.y >= frame.y, 'not above or left of the frame corner');
    assert.deepEqual((await tool('check_layout', { frame: 'Work' })).issues, [], 'and nothing is clipped');
  });

  await check('on a frame a new arrow can end at a node on another frame, and then belongs to neither', async () => {
    await clear();
    await tool('add_frame', { name: 'Left', width: 900, height: 500 });
    await tool('add_frame', { name: 'Right', width: 900, height: 500 });
    await tool('layout_diagram', { nodes: [{ id: 'one', label: 'One' }, { id: 'two', label: 'Two' }], edges: [{ from: 'one', to: 'two' }], frame: 'Left' });
    await tool('layout_diagram', { nodes: [{ id: 'far', label: 'Far' }, { id: 'near', label: 'Near' }], edges: [{ from: 'far', to: 'near' }], frame: 'Right', idPrefix: 'r-' });
    const before = JSON.stringify((await scene()).filter(e => e.type === 'frame').map(f => [f.x, f.y, f.width, f.height]));
    const done = await tool('update_diagram', { frame: 'Left', add: { edges: [{ from: 'two', to: 'Near', label: 'link' }] } });
    assert.ok(done.summary.some(line => line.includes('Connected')));
    const crossing = (await scene()).filter(e => e.type === 'arrow' && !e.frameId);
    assert.equal(crossing.length, 1, 'the new arrow is on no frame');
    assert.equal(JSON.stringify((await scene()).filter(e => e.type === 'frame').map(f => [f.x, f.y, f.width, f.height])), before, 'neither frame grew');
    const again = await tool('update_diagram', { frame: 'Left', add: { edges: [{ from: 'two', to: 'Near', label: 'link' }] } });
    assert.ok(again.warnings?.some(w => w.includes('already there')), 'saying it twice does not draw it twice');
    await assert.rejects(tool('update_diagram', { frame: 'Left', add: { nodes: [{ id: 'new', label: 'New' }], edges: [{ from: 'new', to: 'Near' }] } }), /already on this frame/);
    await assert.rejects(tool('update_diagram', { frame: 'Left', add: { edges: [{ from: 'Far', to: 'Near' }] } }), /already on this frame/);
  });

  await check('the same node id on two frames is told apart by its shape when an arrow is checked for', async () => {
    await clear();
    await tool('add_frame', { name: 'Left', width: 900, height: 500 });
    await tool('add_frame', { name: 'Right', width: 900, height: 500 });
    await tool('layout_diagram', { nodes: [{ id: 'api', label: 'Api' }, { id: 'cache', label: 'Cache' }], edges: [{ from: 'api', to: 'cache' }], frame: 'Right', idPrefix: 'r-' });
    await tool('layout_diagram', { nodes: [{ id: 'api', label: 'Api' }], frame: 'Left', idPrefix: 'l-' });
    const link = { frame: 'Left', add: { edges: [{ from: 'api', to: 'cache' }] } };
    assert.equal((await tool('update_diagram', link)).warnings, undefined, 'not mistaken for the arrow on the other frame');
    assert.ok((await tool('update_diagram', link)).warnings?.some(w => w.includes('already there')), 'a repeat is found');
    assert.equal((await scene()).filter(e => e.type === 'arrow' && !e.frameId).length, 1);
  });

  await check('on a frame a link can name a node on another frame, as an arrow can', async () => {
    await clear();
    await tool('add_frame', { name: 'Left', width: 900, height: 500 });
    await tool('add_frame', { name: 'Right', width: 900, height: 500 });
    await tool('layout_diagram', { nodes: [{ id: 'one', label: 'One' }], frame: 'Left', idPrefix: 'l-' });
    await tool('layout_diagram', { nodes: [{ id: 'near', label: 'Near' }], frame: 'Right', idPrefix: 'r-' });
    await tool('update_diagram', { frame: 'Left', change: { nodes: [{ node: 'One', link: 'Near' }] } });
    assert.equal((await scene()).find(e => e.id === 'l-one').link, '?element=r-near');
    // A name used on this frame is this frame's, even when another frame has one too.
    await tool('layout_diagram', { nodes: [{ id: 'db', label: 'Database' }], frame: 'Left', idPrefix: 'l-' });
    await tool('layout_diagram', { nodes: [{ id: 'db', label: 'Database' }], frame: 'Right', idPrefix: 'r-' });
    await tool('update_diagram', { frame: 'Left', change: { nodes: [{ node: 'One', link: 'Database' }] } });
    assert.equal((await scene()).find(e => e.id === 'l-one').link, '?element=l-db');
  });

  await check('a node gets a link when it is added or changed, a frame is named by its name, and extract reads the link back', async () => {
    await clear();
    await tool('add_frame', { name: 'Overview', width: 900, height: 500 });
    await tool('layout_diagram', { nodes: [{ id: 'one', label: 'One' }, { id: 'two', label: 'Two' }], edges: [{ from: 'one', to: 'two' }] });
    const frame = (await scene()).find(e => e.type === 'frame');
    await tool('update_diagram', { change: { nodes: [{ node: 'One', link: 'Overview' }] }, add: { nodes: [{ id: 'three', label: 'Three', link: 'Two' }], edges: [{ from: 'two', to: 'three' }] } });
    assert.equal((await scene()).find(e => e.id === 'one').link, `?element=${frame.id}`);
    assert.equal((await scene()).find(e => e.id === 'three').link, '?element=two');
    const read = await tool('extract_diagram', {});
    assert.equal(read.nodes.find(n => n.id === 'one').link, 'Overview');
    assert.equal(read.nodes.find(n => n.id === 'three').link, 'two');
    // A frame named like a node's label is the frame; a node's id comes first.
    await tool('update_diagram', { change: { nodes: [{ node: 'Two', label: 'Overview' }] } });
    await tool('update_diagram', { change: { nodes: [{ node: 'three', link: 'Overview' }] } });
    assert.equal((await scene()).find(e => e.id === 'three').link, `?element=${frame.id}`);
    await tool('update_diagram', { change: { nodes: [{ node: 'three', link: 'one' }] } });
    assert.equal((await scene()).find(e => e.id === 'three').link, '?element=one');
    await assert.rejects(tool('update_diagram', { change: { nodes: [{ node: 'One', link: 'nope' }] } }), /no node, frame or element "nope"/);
    await tool('update_diagram', { change: { nodes: [{ node: 'One', link: '' }] } });
    assert.ok(!(await scene()).find(e => e.id === 'one').link, 'an empty link takes it away');
  });

  await check('a cylinder, a queue, a cloud and a person are read back by kind, added, recoloured and removed with all their pieces', async () => {
    await clear();
    const kinds = { db: 'database', jobs: 'queue', net: 'cloud', who: 'person' };
    await tool('layout_diagram', { nodes: Object.entries(kinds).map(([id, kind]) => ({ id, kind, label: id.toUpperCase() })), edges: [{ from: 'who', to: 'net' }, { from: 'net', to: 'jobs' }, { from: 'jobs', to: 'db' }] });
    const read = await tool('extract_diagram', {});
    assert.deepEqual(read.nodes.map(n => [n.id, n.kind]).sort(), Object.entries(kinds).sort());
    assert.equal(read.edges.length, 3);
    assert.equal(read.warnings?.length ?? 0, 0);
    assert.ok(read.nodes.every(n => n.contents?.length >= 1), 'each shape knows its other pieces');
    // Grouping shapes by hand (Ctrl+G) adds an outer group id to every one of them: a shape's pieces still go with their own.
    for (const e of await scene()) await fetch(`${base}/api/elements/${encodeURIComponent(e.id)}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ groupIds: [...(e.groupIds ?? []), 'outer'] }) });
    const regrouped = await tool('extract_diagram', {});
    assert.ok(regrouped.nodes.every(n => n.contents?.length >= 1) && regrouped.nodes.find(n => n.id === 'db').contents.every(id => id.startsWith('db:')));
    // An arrow drawn by hand ends at whatever outline is nearest, often the lid or the head: it still joins the shape.
    await tool('create_element', { id: 'by-hand', type: 'arrow', x: 0, y: 0, startElementId: 'who:head', endElementId: 'db:lid' });
    assert.ok((await tool('extract_diagram', {})).edges.some(e => e.from === 'who' && e.to === 'db' && e.element === 'by-hand'));
    const piecesOf = async id => (await scene()).filter(e => e.groupIds?.some(g => g.startsWith(`${id}:`))).length;
    assert.ok((await piecesOf('db')) >= 3, 'a cylinder is a body, a lid and a box');

    await tool('update_diagram', { add: { nodes: [{ id: 'cache', kind: 'database', label: 'Cache' }], edges: [{ from: 'jobs', to: 'cache' }] } });
    assert.equal((await tool('extract_diagram', {})).nodes.find(n => n.id === 'cache').kind, 'database');
    await tool('update_diagram', { change: { nodes: [{ node: 'db', color: 'red' }] } });
    const lid = (await scene()).find(e => e.id === 'db:lid');
    assert.equal(lid.strokeColor, '#e03131');
    assert.equal(lid.backgroundColor, '#ffc9c9');

    await tool('update_diagram', { remove: { nodes: ['db'] } });
    assert.equal(await piecesOf('db'), 0, 'every piece of the removed shape went with it');
    assert.ok(!(await scene()).some(e => e.id === 'db' || e.id.startsWith('db:')));
    assert.ok(!(await scene()).some(e => e.id === 'by-hand'), 'an arrow bound to a piece goes with the shape');
  });

  await check('the open canvas is told to select what was added and changed', async () => {
    await fresh();
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    const selected = new Promise(resolve => socket.on('message', raw => { const m = JSON.parse(raw.toString()); if (m.type === 'select_elements') resolve(m.ids); }));
    await new Promise(resolve => socket.on('open', resolve));
    await tool('update_diagram', { add: { nodes: [{ id: 'cache', label: 'Cache' }], edges: [{ from: 'api', to: 'cache' }] } });
    const ids = await Promise.race([selected, new Promise((_, reject) => setTimeout(() => reject(new Error('no select message')), 3000))]);
    assert.ok(ids.includes('cache'));
    socket.close();
  });

  await check('a label keeps its shape\'s font when the text or the font is changed', async () => {
    await clear();
    const send = (path, method, body) => fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const labelFont = async () => {
      const { data } = await (await send('/api/export/image', 'POST', { format: 'svg' })).json();
      const text = (data.startsWith('<') ? data : Buffer.from(data, 'base64').toString('utf8')).split('<text')[1];
      return ['font-family', 'font-size'].map(name => text.match(new RegExp(`${name}="([^"]*)"`))?.[1].split(',')[0]);
    };
    await send('/api/elements', 'POST', { id: 'r', type: 'rectangle', x: 0, y: 0, width: 300, height: 100, label: { text: 'Hi' }, fontSize: 28, fontFamily: 'Cascadia' });
    assert.deepEqual(await labelFont(), ['Cascadia Code', '28px']);
    await send('/api/elements/r', 'PUT', { label: { text: 'Hi again' } });
    assert.deepEqual(await labelFont(), ['Cascadia Code', '28px']);
    await send('/api/elements/r', 'PUT', { fontSize: 18 });
    assert.deepEqual(await labelFont(), ['Cascadia Code', '18px']);
  });

  const put = async elements => fetch(`${base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements }) });
  const rect = (id, x, y, width, height, customData) => ({ id, type: 'rectangle', x, y, width, height, customData });
  const node = (id, x, y, width = 120, height = 60) => rect(id, x, y, width, height, { intent: { id, kind: 'box' } });
  const zone = (id, x, y, width, height) => rect(id, x, y, width, height, { intent: { group: id } });
  const members = async () => Object.fromEntries((await tool('extract_diagram', {})).groups.map(g => [g.id, g.nodes]));

  await check('a node added to a group never stretches it over a shape that is not in it', async () => {
    await put([]);
    await tool('layout_diagram', { idPrefix: 'g-', nodes: [{ id: 'svc' }, { id: 'x' }, { id: 'y' }], groups: [{ id: 'd', label: 'data', nodes: ['x', 'y'] }], edges: [{ from: 'svc', to: 'x' }, { from: 'svc', to: 'y' }] });
    const result = await tool('update_diagram', { add: { nodes: [{ id: 'tokens', group: 'data' }], edges: [{ from: 'svc', to: 'tokens' }] } });
    const [group] = (await tool('extract_diagram', {})).groups;
    assert.ok(!group.nodes.includes('svc'), JSON.stringify(group.nodes));
    assert.ok(group.nodes.includes('tokens') || result.warnings?.some(w => /not in the group/.test(w)), 'it is in the group, or the reply says why not');
  });

  await check('a shape sticking out over a group edge does not stop a node being added to the group', async () => {
    await put([zone('z', 0, 0, 900, 600), node('a', 100, 100), node('edge', 820, 300)]);
    const out = await tool('update_diagram', { add: { nodes: [{ id: 'new', group: 'z' }], edges: [{ from: 'a', to: 'new' }] } });
    assert.ok(!out.warnings, JSON.stringify(out.warnings));
    assert.ok((await members()).z.includes('new'));
  });

  await check('a group around the group does not stretch over a shape either', async () => {
    await put([zone('outer', -150, 0, 550, 300), zone('inner', 24, 50, 350, 226), node('a', 60, 110, 280, 130), node('b', -130, 330)]);
    const out = await tool('update_diagram', { add: { nodes: [{ id: 'n1', group: 'inner' }, { id: 'n2', group: 'inner' }, { id: 'n3', group: 'inner' }] } });
    const got = await members();
    assert.ok(!got.outer.includes('b'), JSON.stringify(got));
    for (const id of ['n1', 'n2', 'n3']) assert.ok(got.inner.includes(id) || out.warnings?.some(w => w.includes(`"${id}"`)), id);
  });

  await check('with no room in a group on a frame, the new node stays on the frame and out of the group', async () => {
    await put([{ id: 'F', type: 'frame', name: 'F', x: 0, y: 0, width: 700, height: 600 },
      ...[zone('z', 200, 200, 200, 150), node('a', 240, 250), node('l', 40, 210, 120, 130), node('r', 420, 150, 120, 300), node('b', 150, 370, 300), node('t', 150, 120, 300)].map(e => ({ ...e, frameId: 'F' }))]);
    const out = await tool('update_diagram', { frame: 'F', add: { nodes: [{ id: 'new', group: 'z' }], edges: [{ from: 'a', to: 'new' }] } });
    const added = (await scene()).find(e => e.id === 'new');
    assert.ok(added.x >= 0 && added.y >= 0, `${added.x},${added.y}`);
    const got = await members();
    assert.deepEqual(['l', 'r', 'b', 't'].filter(id => got.z.includes(id)), []);
    assert.equal(got.z.includes('new'), !out.warnings?.some(w => w.includes('not in the group')), 'the warning says what happened');
  });

  await check('a spot inside the group that would stretch it over a shape is passed over for another inside it', async () => {
    await put([zone('z', 0, 0, 900, 600), ...[24, 174, 324, 474, 624].map((x, i) => node(`m${i}`, x, 44)), node('edge', 850, 400)]);
    const out = await tool('update_diagram', { add: { nodes: [{ id: 'new', group: 'z' }] } });
    assert.ok(!out.warnings, JSON.stringify(out.warnings));
    const got = await members();
    assert.ok(got.z.includes('new') && !got.z.includes('edge'), JSON.stringify(got.z));
  });

  const er = { direction: 'right', nodes: [
    { id: 'users', kind: 'table', rows: [{ name: 'id', value: 'uuid', marker: 'PK' }] },
    { id: 'orders', kind: 'table', rows: [{ name: 'id', value: 'uuid' }, { name: 'user_id', value: 'uuid' }, { name: 'note', value: 'text' }] }
  ], edges: [{ from: 'orders', to: 'users', fromColumn: 'user_id', toColumn: 'id' }, { from: 'orders', to: 'users', fromColumn: 'note', label: 'mentions' }] };
  const rows = [{ name: 'id', value: 'uuid' }, { name: 'user_id', value: 'uuid' }, { name: 'created_at', value: 'timestamp with time zone' }];
  const textOf = (all, id) => (all.find(e => e.type === 'text' && e.containerId === id)?.text ?? all.find(e => e.id === id).label.text).replace(/\s+/g, ' ').trim();

  await check('a renamed decision is wrapped and sized as layout_diagram does, round its middle, and read back without the breaks', async () => {
    await clear();
    await tool('layout_diagram', { nodes: [{ id: 'd', label: 'Valid?', kind: 'decision' }, { id: 'b', label: 'Ship' }], edges: [{ from: 'd', to: 'b' }] });
    const before = (await scene()).find(e => e.id === 'd');
    const label = 'Has the customer confirmed the delivery address and payment?';
    await tool('update_diagram', { change: { nodes: [{ node: 'd', label }] } });
    const after = (await scene()).find(e => e.id === 'd');
    assert.ok(after.label.text.includes('\n'), after.label.text);
    assert.ok(after.width > after.height * 1.5, `${after.width}x${after.height}`);
    assert.equal(after.x + after.width / 2, before.x + before.width / 2);
    assert.equal((await tool('extract_diagram', {})).nodes.find(n => n.id === 'd').label, label);
    await fetch(`${base}/api/elements/d`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fontSize: 36 }) });
    await tool('update_diagram', { change: { nodes: [{ node: 'd', label: `${label} Really?` }] } });
    assert.deepEqual((await tool('check_layout', {})).issues.filter(i => i.kind === 'text-overflow'), []);
  });

  await check('setting a table\'s columns keeps the arrows of those that stay and takes those of the ones that go', async () => {
    await clear();
    await tool('layout_diagram', er);
    const before = await scene();
    const out = await tool('update_diagram', { change: { nodes: [{ node: 'orders', rows }] }, add: { edges: [{ from: 'orders', to: 'users', fromColumn: 'created_at', label: 'at' }] } });
    assert.match(out.summary[0], /added created_at; removed note and 1 arrow$/);
    const after = await scene();
    const card = after.find(e => e.id === 'orders');
    const table = after.filter(e => e.groupIds?.[0] === 'orders:card' && e.customData?.intent?.part);
    assert.deepEqual(table.filter(e => e.customData.intent.part === 'row').sort((a, b) => a.y - b.y).map(e => textOf(after, e.id)), ['id uuid', 'user_id uuid', 'created_at timestamp with time zone']);
    assert.ok(table.every(e => e.x === card.x && e.width === card.width), 'one width');
    assert.equal(card.y, before.find(e => e.id === 'orders').y);
    const users = after.find(e => e.id === 'users');
    assert.deepEqual([users.x, users.y], [before.find(e => e.id === 'users').x, before.find(e => e.id === 'users').y]);
    assert.ok(users.x - (card.x + card.width) >= 30, 'the wider table leaves room for its arrows');
    const from = e => e.startBinding?.elementId ?? e.start?.id;
    const kept = before.find(e => e.type === 'arrow' && from(e) === 'orders:row-2');
    assert.ok(after.some(e => e.id === kept.id && from(e) === 'orders:row-2'));
    assert.equal(after.filter(e => e.type === 'arrow').length, 2);
    assert.deepEqual((await tool('check_layout', {})).issues, []);
  });

  const byBindings = async () => {
    // As a browser saves them: bindings, and no start or end.
    const drawn = await scene();
    const all = drawn.map(e => (e.type === 'arrow' ? { ...e, start: undefined, end: undefined, startBinding: { elementId: e.start?.id ?? e.startBinding?.elementId, focus: 0, gap: 1 }, endBinding: { elementId: e.end?.id ?? e.endBinding?.elementId, focus: 0, gap: 1 } }
      : { ...e, boundElements: [...(e.boundElements ?? []).filter(b => b.type !== 'arrow'), ...drawn.filter(a => a.type === 'arrow' && [a.start?.id, a.end?.id].includes(e.id)).map(a => ({ id: a.id, type: 'arrow' }))] }));
    await fetch(`${base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: all }) });
  };

  await check('arrows a browser saved follow their rows too', async () => {
    await clear();
    await tool('layout_diagram', er);
    const straight = (await scene()).find(e => e.type === 'arrow').id;
    await fetch(`${base}/api/elements/${straight}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elbowed: false }) });
    await byBindings();
    await tool('update_diagram', { change: { nodes: [{ node: 'orders', rows: [{ name: 'a' }, { name: 'b' }, ...er.nodes[1].rows] }] } });
    assert.deepEqual((await tool('check_layout', {})).issues.filter(i => /detached|broken/.test(i.kind)), []);
    assert.equal((await scene()).find(e => e.id === straight).elbowed, false);
  });

  await check('a saved curve keeps its bend and a free end stays, whether its row moves or not', async () => {
    await clear();
    await tool('layout_diagram', er);
    const row = (await scene()).find(e => e.id === 'orders:row-2');
    const right = row.x + row.width;
    const curve = (id, points, bound) => ({ id, type: 'arrow', x: right + 8, y: row.y + 17, points, elbowed: false, roundness: { type: 2 },
      startBinding: { elementId: 'orders:row-2', focus: 0, gap: 8 }, endBinding: bound ? { elementId: 'users', focus: 0, gap: 8 } : null });
    const drawn = (await scene()).filter(e => e.type !== 'arrow');
    drawn.find(e => e.id === 'orders:row-2').boundElements = [{ id: 'bend', type: 'arrow' }, { id: 'free', type: 'arrow' }];
    await fetch(`${base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: [...drawn, curve('bend', [[0, 0], [40, -60], [80, 0]], true), curve('free', [[0, 0], [400, 200]], false)] }) });
    const absolute = async id => { const e = (await scene()).find(x => x.id === id); return e.points.map(p => [Math.round(e.x + p[0]), Math.round(e.y + p[1])]); };
    const [bend, free] = [await absolute('bend'), await absolute('free')];
    await tool('update_diagram', { change: { nodes: [{ node: 'orders', rows: [...er.nodes[1].rows, { name: 'z' }] }] } });
    assert.deepEqual([await absolute('bend'), await absolute('free')], [bend, free]);
    await tool('update_diagram', { change: { nodes: [{ node: 'orders', rows: [{ name: 'n' }, ...er.nodes[1].rows] }] } });
    const [bend2, free2] = [await absolute('bend'), await absolute('free')];
    assert.deepEqual([bend2[0][1], bend2[1], bend2[2]], [bend[0][1] + 34, bend[1], bend[2]]);
    assert.deepEqual([free2[0][1], free2[1]], [free[0][1] + 34, free[1]]);
  });

  await check('an arrow saved against a table stays on it when most rows go', async () => {
    await clear();
    const rows = Array.from({ length: 8 }, (_, i) => ({ name: `c${i}` }));
    await tool('layout_diagram', { direction: 'right', nodes: [{ id: 't', kind: 'table', rows }, { id: 'n' }], edges: [{ from: 't', to: 'n' }] });
    await fetch(`${base}/api/elements/${(await scene()).find(e => e.type === 'arrow').id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elbowed: false }) });
    await byBindings();
    await tool('update_diagram', { change: { nodes: [{ node: 't', rows: rows.slice(0, 2) }] } });
    const all = await scene();
    const [card, arrow] = [all.find(e => e.id === 't'), all.find(e => e.type === 'arrow')];
    assert.ok(arrow.y + arrow.points[0][1] <= card.y + card.height);
  });

  await check('a table that grows leftward takes its stored text along', async () => {
    await clear();
    await tool('layout_diagram', { direction: 'right', nodes: [{ id: 't', kind: 'table', rows: [{ name: 'a' }] }, { id: 'n' }], edges: [{ from: 't', to: 'n' }] });
    const drawn = (await scene()).filter(e => e.type !== 'arrow');
    const row = drawn.find(e => e.id === 't:row-1');
    const text = { id: 'row-text', type: 'text', containerId: row.id, x: row.x + 5, y: row.y + 8, width: 10, height: 17, text: 'a', originalText: 'a', groupIds: row.groupIds };
    await fetch(`${base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: [...drawn, text] }) });
    await tool('update_diagram', { change: { nodes: [{ node: 't', rows: [{ name: 'a' }, { name: 'a_much_longer_column_name' }] }] } });
    const all = await scene();
    const now = all.find(e => e.id === 't:row-1');
    assert.ok(now.x < row.x, 'it grew leftward');
    assert.equal(all.find(e => e.id === 'row-text').x, now.x + 5);
  });

  await check('an unknown key and a second column of one name are refused, and nothing changes', async () => {
    await clear();
    await tool('layout_diagram', { nodes: [{ id: 't', kind: 'table', rows: [{ name: 'a' }] }] });
    const before = JSON.stringify(await scene());
    for (const bad of [{ change: { nodes: [{ node: 't', colour: 'red' }] } }, { change: { nodes: [{ node: 't', rows: [{ name: 'a', type: 'int' }] }] } }, { nodes: [] }, { change: { nodes: [{ node: 't', evidence: { grade: 'parsed', file: 'a.sql', line: [1, 2] } }] } }]) {
      await assert.rejects(tool('update_diagram', bad), /[Uu]nrecognized/, JSON.stringify(bad));
    }
    await assert.rejects(tool('update_diagram', { change: { nodes: [{ node: 't', rows: [{ name: 'a' }, { name: 'a' }] }] } }), /two columns named "a"/);
    assert.equal(JSON.stringify(await scene()), before);
  });

  await check('a copied table, an empty one on a frame, and the same table twice', async () => {
    await clear();
    await tool('layout_diagram', { nodes: [{ id: 't', kind: 'table', rows: [{ name: 'a' }] }] });
    await tool('duplicate_elements', { elementIds: ['t'], offsetX: 600 });
    const copy = (await tool('extract_diagram', {})).nodes.find(n => n.id !== 't').id;
    await tool('update_diagram', { change: { nodes: [{ node: copy, rows: [{ name: 'a' }, { name: 'b' }] }] } });
    await tool('update_diagram', { add: { nodes: [{ id: 'n' }], edges: [{ from: copy, to: 'n', fromColumn: 'b' }] } });
    await assert.rejects(tool('update_diagram', { change: { nodes: [{ node: 't', rows: [{ name: 'a' }] }, { node: 't', rows: [{ name: 'c' }] }] } }), /twice/);
    await clear();
    await fetch(`${base}/api/elements`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'f', type: 'frame', x: 0, y: 0, width: 800, height: 600, name: 'F' }) });
    await tool('layout_diagram', { nodes: [{ id: 'e', kind: 'table', rows: [] }], frame: 'F' });
    await tool('update_diagram', { change: { nodes: [{ node: 'e', rows: [{ name: 'a' }] }] } });
    assert.ok((await scene()).filter(x => x.customData?.intent?.part === 'row').every(x => x.frameId === 'f'));
  });

  await check('a description is drawn with a node, set and removed by an update, and read back', async () => {
    await clear();
    await tool('layout_diagram', { nodes: [{ id: 'a', description: 'First' }, { id: 't', kind: 'table', rows: [{ name: 'id' }] }], edges: [{ from: 'a', to: 't' }] });
    const of = async () => Object.fromEntries((await tool('extract_diagram', {})).nodes.map(n => [n.id, n.description]));
    assert.deepEqual(await of(), { a: 'First', t: undefined });
    await tool('update_diagram', { add: { nodes: [{ id: 'n', description: 'New' }] }, change: { nodes: [{ node: 't', description: 'Rows' }] } });
    await fetch(`${base}/api/elements/a`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ customData: { mine: 1 } }) });
    assert.deepEqual(await of(), { a: 'First', t: 'Rows', n: 'New' });
    await tool('update_diagram', { change: { nodes: [{ node: 'a', description: '' }] } });
    assert.equal((await of()).a, undefined);
    await tool('update_diagram', { change: { nodes: [{ node: 'a', evidence: { grade: 'inferred' } }] } });
    await tool('update_diagram', { change: { nodes: [{ node: 'a', evidence: { grade: 'parsed', file: 'src/a.ts', lines: [1, 2] }, description: 'both' }] } });
    const a = (await tool('extract_diagram', {})).nodes.find(n => n.id === 'a');
    assert.deepEqual([a.evidence.grade, a.description], ['parsed', 'both']);
  });

  await check('a table that grows taller moves what is under it down as far, and nothing else', async () => {
    await clear();
    const table = (id) => ({ id, kind: 'table', rows: [{ name: 'a' }] });
    await tool('layout_diagram', { nodes: [table('top'), table('under'), table('last'), { id: 'aside' }], edges: [{ from: 'top', to: 'under' }, { from: 'under', to: 'last' }], groups: [{ label: 'All', nodes: ['top', 'under', 'last'] }] });
    await fetch(`${base}/api/elements/aside`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ x: 900 }) });
    const was = positions(await scene());
    const rows = Array.from({ length: 6 }, (_, i) => ({ name: `c${i}` }));
    const result = await tool('update_diagram', { change: { nodes: [{ node: 'top', rows }, { node: 'under', rows: rows.slice(0, 2) }] } });
    assert.ok(!result.warnings, JSON.stringify(result.warnings));
    const all = await scene();
    const now = positions(all);
    const grown = now.top[3] - was.top[3];
    assert.ok(grown > 0);
    assert.deepEqual([now.top[0], now.top[1], now.aside], [was.top[0], was.top[1], was.aside]);
    assert.equal(now.under[1], was.under[1] + grown);
    // What the second table grew by is added for the one under both.
    assert.equal(now.last[1], was.last[1] + grown + now.under[3] - was.under[3]);
    for (const id of ['under-header', 'last:row-1']) assert.equal(now[id][1] - was[id][1], now[id.split(/[:-]/)[0]][1] - was[id.split(/[:-]/)[0]][1], id);
    const zone = all.find(e => e.customData?.intent?.group);
    assert.ok(now.last[1] + now.last[3] <= zone.y + zone.height, 'the group holds them still');
  });

  const names = (n) => Array.from({ length: n }, (_, i) => ({ name: `c${i}` }));
  const putAll = (elements) => fetch(`${base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements }) });
  const tableNode = (id, n = 1) => ({ id, kind: 'table', rows: names(n) });

  await check('a table that gets wider moves what is beside it to the right as far, and grows its group', async () => {
    await clear();
    await tool('layout_diagram', { nodes: [tableNode('team'), tableNode('user'), tableNode('last')], edges: [], groups: [{ label: 'All', nodes: ['team', 'user', 'last'] }] });
    const drawn = await scene();
    const team = drawn.find(e => e.id === 'team');
    // Side by side, with a shape close on the left so it cannot grow that way.
    const starts = { team: 300, user: 340 + team.width, last: 380 + 2 * team.width };
    const nodeOf = e => e.id.split(/[:-]/)[0];
    const move = e => (nodeOf(e) in starts ? { x: e.x + starts[nodeOf(e)] - drawn.find(t => t.id === nodeOf(e)).x, y: e.y + team.y - drawn.find(t => t.id === nodeOf(e)).y } : {});
    // The group's box is made to hold them where they are put.
    await putAll([...drawn.map(e => ({ ...e, ...move(e), ...(e.customData?.intent?.group && e.type !== 'text' ? { x: 130, width: starts.last + team.width + 40 - 130 } : {}) })), { id: 'left', type: 'rectangle', x: 160, y: team.y, width: 100, height: 60 }]);
    const was = positions(await scene());
    const result = await tool('update_diagram', { change: { nodes: [{ node: 'team', rows: [{ name: 'a_column_with_a_much_longer_name_than_before' }] }] } });
    assert.ok(!result.warnings, JSON.stringify(result.warnings));
    const all = await scene();
    const now = positions(all);
    const wider = now.team[2] - was.team[2];
    assert.ok(wider > 40);
    assert.deepEqual([now.team[0], now.team[1], now.left], [was.team[0], was.team[1], was.left]);
    for (const id of ['user', 'user-header', 'user:row-1']) assert.deepEqual([now[id][0] - was[id][0], now[id][1] - was[id][1]], [wider, 0], id);
    assert.ok(now.last[0] >= now.user[0] + now.user[2], 'the next one is clear too');
    const zone = all.find(e => e.customData?.intent?.group);
    assert.ok(now.last[0] + now.last[2] <= zone.x + zone.width, 'the group holds them still');
  });

  await check('a shape made of several goes down whole, with its subtext', async () => {
    await clear();
    await tool('layout_diagram', { nodes: [tableNode('top'), { id: 'db', kind: 'database' }], edges: [{ from: 'top', to: 'db' }] });
    const drawn = await scene();
    const db = drawn.find(e => e.id === 'db');
    await putAll([...drawn, { id: 'sub', type: 'text', x: db.x, y: db.y + db.height - 2, width: 40, height: 16, text: 's', customData: { subtextOf: 'db' } }]);
    const was = positions(await scene());
    await tool('update_diagram', { change: { nodes: [{ node: 'top', rows: names(8) }] } });
    const now = positions(await scene());
    const down = now.db[1] - was.db[1];
    assert.ok(down > 0);
    for (const id of Object.keys(was).filter(id => id === 'sub' || id.startsWith('db'))) assert.equal(now[id][1] - was[id][1], down, id);
  });

  await check('a group below goes down with its table and title, and does not overlap the one that grew', async () => {
    await clear();
    await tool('layout_diagram', { nodes: [tableNode('top'), tableNode('under'), { id: 'b' }, { id: 'c' }],
      groups: [{ label: 'A', nodes: ['top'] }, { label: 'B', nodes: ['under', 'b', 'c'] }],
      edges: [{ from: 'top', to: 'under' }, { from: 'under', to: 'b' }, { from: 'under', to: 'c' }, { from: 'b', to: 'c' }] });
    const arrow = (await scene()).find(e => e.type === 'arrow' && (e.end?.id ?? e.endElementId ?? e.endBinding?.elementId) === 'c' && (e.start?.id ?? e.startElementId ?? e.startBinding?.elementId) === 'b');
    const bent = [[0, 0], [-40, arrow.points.at(-1)[1] / 2], arrow.points.at(-1)];
    await fetch(`${base}/api/elements/${arrow.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elbowed: false, points: bent }) });
    const before = (await scene());
    const stored = before.find(e => e.id === arrow.id).points;
    await tool('update_diagram', { change: { nodes: [{ node: 'top', rows: names(8) }, { node: 'under', rows: names(3) }] } });
    const all = await scene();
    const [a, b] = all.filter(e => e.type === 'rectangle' && e.customData?.intent?.group).sort((x, y) => x.y - y.y);
    assert.ok(!overlap(a, b), JSON.stringify([a, b]));
    assert.deepEqual([b.x, b.width], (({ x, width }) => [x, width])(before.find(e => e.id === b.id)), 'it only moved and got taller');
    assert.deepEqual(all.find(e => e.id === arrow.id).points, stored, 'the bend went with it');
  });

  await check('a row with its own text goes while its table is pushed down', async () => {
    await clear();
    await tool('layout_diagram', { nodes: [tableNode('top'), tableNode('under', 2)], edges: [{ from: 'top', to: 'under' }] });
    const drawn = (await scene()).filter(e => e.type !== 'arrow');
    const row = drawn.find(e => e.id === 'under:row-2');
    row.boundElements = [...(row.boundElements ?? []), { id: 'row-text', type: 'text' }];
    await putAll([...drawn, { id: 'row-text', type: 'text', containerId: row.id, x: row.x + 5, y: row.y + 8, width: 10, height: 17, text: 'c1', originalText: 'c1', groupIds: row.groupIds }]);
    await tool('update_diagram', { change: { nodes: [{ node: 'top', rows: names(8) }, { node: 'under', rows: names(1) }] } });
    assert.ok(!(await scene()).some(e => e.id === 'row-text'));
  });

  await check('a group that grows pushes what is under it instead of taking it in', async () => {
    await clear();
    await tool('layout_diagram', { nodes: [tableNode('l'), tableNode('r'), { id: 'x' }], groups: [{ label: 'A', nodes: ['l', 'r'] }], edges: [{ from: 'r', to: 'x' }] });
    await tool('update_diagram', { change: { nodes: [{ node: 'l', rows: names(12) }] } });
    const group = (await tool('extract_diagram', {})).groups[0];
    assert.deepEqual([...group.nodes].sort(), ['l', 'r']);
  });

  await check('a pushed container keeps its members, and its pinned arrow and that arrow\'s label go whole', async () => {
    await clear();
    await tool('layout_diagram', { nodes: [tableNode('top'), { id: 'u' }, { id: 'db', kind: 'database' }], edges: [{ from: 'top', to: 'u' }, { from: 'u', to: 'db', label: 'reads' }] });
    await tool('create_container', { ids: ['u', 'db'], title: 'C' });
    const drawn = await scene();
    const arrow = drawn.find(e => e.type === 'arrow' && (e.end?.id ?? e.endElementId ?? e.endBinding?.elementId) === 'db');
    const [from, to] = [arrow.points[0], arrow.points.at(-1)];
    const points = [from, [30, from[1]], [30, to[1]], to];
    await fetch(`${base}/api/elements/${arrow.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ points, fixedSegments: [{ index: 2, start: points[1], end: points[2] }] }) });
    const before = await scene();
    const was = positions(before);
    const stored = before.find(e => e.id === arrow.id);
    const result = await tool('update_diagram', { change: { nodes: [{ node: 'top', rows: names(8) }] } });
    assert.ok(!result.warnings, JSON.stringify(result.warnings));
    const all = await scene();
    const now = positions(all);
    const down = now.u[1] - was.u[1];
    assert.ok(down > 0);
    for (const id of Object.keys(was).filter(id => !id.startsWith('top'))) assert.equal(now[id][1] - was[id][1], down, id);
    const moved = all.find(e => e.id === arrow.id);
    assert.deepEqual([moved.points, moved.fixedSegments, moved.height, moved.y], [stored.points, stored.fixedSegments, stored.height, stored.y + down]);
  });

  await check('a container goes down with all of its members, and grows when a table in it does', async () => {
    const build = async (container) => {
      await clear();
      await tool('layout_diagram', { nodes: [tableNode('top'), { id: 'u' }, { id: 'db', kind: 'database' }, tableNode('t2')] });
      const drawn = await scene();
      const top = drawn.find(e => e.id === 'top');
      // Side by side under `top`, with the database and the second table clear of it sideways.
      for (const [i, id] of ['u', 'db', 't2'].entries()) {
        const card = drawn.find(e => e.id === id);
        const [dx, dy] = [top.x + i * 300 - card.x, top.y + top.height + 100 - card.y];
        for (const e of drawn.filter(e => e.id === id || (card.groupIds?.[0] && e.groupIds?.[0] === card.groupIds[0]) || e.containerId === id)) { e.x += dx; e.y += dy; }
      }
      await putAll(drawn);
      await tool('create_container', { ids: container, title: 'C' });
      return positions(await scene());
    };
    let was = await build(['u', 'db', 't2']);
    await tool('update_diagram', { change: { nodes: [{ node: 'top', rows: names(8) }, { node: 't2', rows: names(2) }] } });
    let now = positions(await scene());
    const down = now.u[1] - was.u[1];
    assert.ok(down > 0);
    for (const id of Object.keys(was).filter(id => !id.startsWith('top') && id in now)) assert.equal(now[id][1] - was[id][1], down, id);

    was = await build(['top', 'u']);
    const result = await tool('update_diagram', { change: { nodes: [{ node: 'top', rows: names(8) }] } });
    now = positions(await scene());
    const backdrop = (await scene()).find(e => e.customData?.container);
    assert.ok(now.u[1] >= now.top[1] + now.top[3], 'u is under the table');
    assert.ok(now.u[1] + now.u[3] <= backdrop.y + backdrop.height, 'and still in the container');
    assert.ok(!result.warnings, JSON.stringify(result.warnings));
  });

  await check('rows can be set only on a table', async () => {
    await clear();
    await tool('layout_diagram', { nodes: [{ id: 'a' }] });
    await assert.rejects(tool('update_diagram', { change: { nodes: [{ node: 'a', rows }] } }), /not a table/);
  });
} finally {
  child.kill('SIGTERM');
}
process.exit(failed ? 1 : 0);
