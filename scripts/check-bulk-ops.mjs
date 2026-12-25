#!/usr/bin/env node
// Bulk and layout tools for agents: adopting into frames, wrapping, deleting, moving, stacking, copying, paging.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort } from './lib/free-port.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', EXPRESS_SERVER_URL: base, ENABLE_CANVAS_SYNC: 'true' };
const child = spawn('node', [join(root, 'dist', 'server.js')], { env, stdio: 'ignore' });

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

// One MCP tool call over HTTP; the result is the JSON text the tool returned.
async function tool(name, args = {}) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const line = (await res.text()).split('\n').find(l => l.startsWith('data: '));
  const result = JSON.parse(line.slice(6)).result;
  const text = result.content[0].text;
  if (result.isError) throw new Error(text);
  const start = text.indexOf('{') >= 0 && (text.indexOf('[') < 0 || text.indexOf('{') < text.indexOf('[')) ? text.indexOf('{') : text.indexOf('[');
  return JSON.parse(text.slice(start, Math.max(text.lastIndexOf('}'), text.lastIndexOf(']')) + 1));
}
// Labelled shapes arrive the way the browser saves them, over REST: the tool schema carries no bound-text fields.
const seed = elements => fetch(`${base}/api/elements/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements }) }).then(r => r.json());
const scene = async () => (await (await fetch(`${base}/api/elements`)).json()).elements;
const find = async id => (await scene()).find(e => e.id === id);
const cli = (...args) => {
  const run = spawnSync('node', [join(root, 'dist', 'bin.js'), ...args], { env: { ...env, DAIGRAM_NO_AUTOSTART: '1' }, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
};
// A shape and a text element bound to it, as the browser saves a labelled shape.
const box = (id, x, y) => ({ id, type: 'rectangle', x, y, width: 120, height: 60 });
const labelled = (id, x, y, text) => [
  { ...box(id, x, y), boundElements: [{ id: `t-${id}`, type: 'text' }] },
  { id: `t-${id}`, type: 'text', x: x + 20, y: y + 20, width: 80, height: 20, text, originalText: text, containerId: id },
];

try {
  const deadline = Date.now() + 20000;
  for (;;) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('the server did not start');
    await new Promise(r => setTimeout(r, 100));
  }

  await check('a batch reply lists ids, not the elements, and a single one drops the bookkeeping', async () => {
    await seed([...labelled('a', 0, 0, 'Alpha'), ...labelled('b', 300, 0, 'Beta')]);
    const made = await tool('batch_create_elements', { elements: [box('far', 2000, 2000), box('far2', 2200, 2000)] });
    assert.equal(made.count, made.ids.length);
    assert.ok(!('elements' in made));
    assert.ok(made.ids.includes('far'));
    const single = await tool('create_element', { id: 'solo', type: 'rectangle', x: 0, y: 500, width: 10, height: 10 });
    assert.ok(!('createdAt' in single) && !('version' in single) && !('seed' in single));
    await tool('delete_elements', { ids: ['solo'] });
  });

  await check('move_elements_to_frame puts elements and their labels on a frame without moving them', async () => {
    const frame = (await tool('add_frame', { name: 'F1', width: 200, height: 200 })).frame;
    const before = await find('a');
    const label = (await scene()).find(e => e.containerId === 'a');
    assert.ok(label, 'the shape has a bound label');
    const moved = await tool('move_elements_to_frame', { ids: ['a'], frame: 'F1' });
    assert.ok(moved.ids.includes('a') && moved.ids.includes(label.id));
    const after = await find('a');
    assert.equal(after.frameId, frame.id);
    assert.deepEqual([after.x, after.y], [before.x, before.y], 'not moved');
    assert.equal((await find(label.id)).frameId, frame.id);
    // The new frame sits in free space to the right, so the shape (still at the origin) lies outside it and is clipped.
    assert.equal(moved.outside, 2, 'the reply counts what lies outside the frame');
  });

  await check('add_frame around wraps elements in a fitted frame and puts them on it', async () => {
    const wrapped = await tool('add_frame', { name: 'Wrap', around: ['b'], padding: 30 });
    assert.equal(wrapped.adopted, 2, 'the shape and its label');
    const frame = await find(wrapped.frame.id);
    const shape = await find('b');
    assert.deepEqual([frame.x, frame.y, frame.width, frame.height], [shape.x - 30, shape.y - 30, shape.width + 60, shape.height + 60]);
    assert.equal(shape.frameId, frame.id);
  });

  await check('move_elements moves a shape with its label and an arrow follows', async () => {
    await seed([...labelled('m1', 1000, 1000, 'One'), ...labelled('m2', 1400, 1000, 'Two'), { id: 'link', type: 'arrow', x: 1120, y: 1030, width: 280, height: 0, start: { id: 'm1' }, end: { id: 'm2' } }]);
    const label = (await scene()).find(e => e.containerId === 'm1');
    const before = { shape: await find('m1'), label, arrow: await find('link') };
    const result = await tool('move_elements', { ids: ['m1', 'm2'], dx: 50, dy: 70 });
    assert.ok(result.ids.includes('m1') && result.ids.includes(label.id));
    const after = { shape: await find('m1'), label: await find(label.id), arrow: await find('link') };
    assert.deepEqual([after.shape.x, after.shape.y], [before.shape.x + 50, before.shape.y + 70]);
    assert.deepEqual([after.label.x, after.label.y], [before.label.x + 50, before.label.y + 70]);
    assert.ok(Math.abs(after.arrow.x - before.arrow.x - 50) < 2 && Math.abs(after.arrow.y - before.arrow.y - 70) < 2, 'the arrow between two moved shapes moved with them');
  });

  await check('reorder_elements sends shapes to the back or the front, with their labels', async () => {
    await tool('reorder_elements', { ids: ['m2'], to: 'back' });
    const ids = (await scene()).map(e => e.id);
    const label = (await scene()).find(e => e.containerId === 'm2').id;
    assert.deepEqual(ids.slice(0, 2), ['m2', label]);
    await tool('reorder_elements', { ids: ['m2'], to: 'front' });
    assert.deepEqual((await scene()).map(e => e.id).slice(-2), ['m2', label]);
  });

  await check('delete_elements takes the arrows joined to a deleted shape, and their labels, with it, and leaves arrows between the others', async () => {
    await seed([
      { id: 'da', type: 'rectangle', x: 0, y: 1500, width: 100, height: 60 }, { id: 'db', type: 'rectangle', x: 300, y: 1500, width: 100, height: 60 }, { id: 'dc', type: 'rectangle', x: 600, y: 1500, width: 100, height: 60 },
      { id: 'ab', type: 'arrow', x: 100, y: 1530, start: { id: 'da' }, end: { id: 'db' } }, { id: 'bc', type: 'arrow', x: 400, y: 1530, start: { id: 'db' }, end: { id: 'dc' } }
    ]);
    const result = await tool('delete_elements', { ids: ['da'] });
    assert.deepEqual(result.ids.sort(), ['ab', 'da']);
    const left = (await scene()).map(e => e.id);
    assert.ok(left.includes('bc') && left.includes('db') && !left.includes('ab'));
  });

  await check('delete_elements removes several elements and their labels at once, and refuses a missing id and a frame', async () => {
    const label = (await scene()).find(e => e.containerId === 'm1').id;
    const result = await tool('delete_elements', { ids: ['m1', 'm2'] });
    assert.ok(result.ids.includes(label));
    assert.equal(await find('m1'), undefined);
    await assert.rejects(tool('delete_elements', { ids: ['nope'] }), /Not found: nope/);
    await assert.rejects(tool('delete_elements', { ids: [(await scene()).find(e => e.type === 'frame').id] }), /frame/i);
  });

  await check('duplicate_elements is a true copy: labels come along and point at the copies; a frame can be given', async () => {
    const copied = await tool('duplicate_elements', { elementIds: ['b'], offsetX: 0, offsetY: 200, frame: 'F1' });
    assert.equal(copied.count, 2);
    const all = await scene();
    const [shapeId] = copied.ids.filter(id => all.find(e => e.id === id).type === 'rectangle');
    const copy = all.find(e => e.id === shapeId);
    const labelCopy = all.find(e => e.containerId === shapeId);
    assert.ok(labelCopy, 'the copy has its own label');
    assert.ok(copy.boundElements.some(b => b.id === labelCopy.id), 'the copy points at its label');
    assert.ok(!copy.boundElements.some(b => b.id === (all.find(e => e.containerId === 'b').id)), 'not at the original\'s');
    assert.equal(copy.frameId, (await find((await tool('list_frames'))[0].id)).id);
  });

  await check('copying arrows: between copied shapes they join the copies; alone they join nothing; the originals are untouched', async () => {
    await seed([box('ca', 3000, 0), box('cb', 3300, 0), { id: 'cl', type: 'arrow', x: 3120, y: 30, width: 180, height: 0, start: { id: 'ca' }, end: { id: 'cb' } }]);
    const original = await find('cl');
    const all = await tool('duplicate_elements', { elementIds: ['ca', 'cb', 'cl'], offsetX: 0, offsetY: 400 });
    const scene1 = await scene();
    const [arrow] = all.ids.map(id => scene1.find(e => e.id === id)).filter(e => e.type === 'arrow');
    const [shapeA, shapeB] = all.ids.map(id => scene1.find(e => e.id === id)).filter(e => e.type === 'rectangle');
    assert.deepEqual([arrow.start.id, arrow.end.id], [shapeA.id, shapeB.id]);
    assert.ok(Math.abs(arrow.y - original.y - 400) < 2, 'the copied arrow is 400 below, not on the original');
    assert.deepEqual([(await find('cl')).x, (await find('cl')).y], [original.x, original.y]);
    const lone = await tool('duplicate_elements', { elementIds: ['cl'], offsetX: 0, offsetY: 800 });
    const alone = await find(lone.ids[0]);
    assert.ok(!alone.start && !alone.end, 'attached to nothing');
  });

  await check('moving: an arrow bound only by start/end is left to the server, a free one moves; infinity is refused; adoption says what it took from another frame', async () => {
    await seed([box('mv1', 4000, 0), box('mv2', 4300, 0), { id: 'mva', type: 'arrow', x: 4120, y: 30, width: 180, height: 0, start: { id: 'mv1' }, end: { id: 'mv2' } }, { id: 'free', type: 'arrow', x: 5000, y: 0, width: 50, height: 0 }]);
    const free = await find('free');
    await tool('move_elements', { ids: ['mv1', 'mv2', 'mva', 'free'], dx: 10, dy: 20 });
    assert.deepEqual([(await find('free')).x, (await find('free')).y], [free.x + 10, free.y + 20]);
    const arrow = await find('mva');
    assert.ok(Math.abs(arrow.y - 50) < 2 && Math.abs(arrow.x - 4130) < 12, 'moved once, by the reroute');
    await assert.rejects(tool('move_elements', { ids: ['mv1'], dx: 1e999 }));
    await tool('add_frame', { name: 'Other' });
    await tool('move_elements_to_frame', { ids: ['mv1'], frame: 'Other' });
    assert.equal((await tool('move_elements_to_frame', { ids: ['mv1'], frame: 'F1' })).reassigned, 1);
  });

  await check('moving a whole diagram moves an arrow bound as Excalidraw binds it (a converted Mermaid diagram), and follows the one shape that moves', async () => {
    const bound = { id: 'nat', type: 'arrow', x: 6120, y: 30, width: 180, height: 0, points: [[0, 0], [180, 0]], startBinding: { elementId: 'nb1', focus: 0, gap: 1 }, endBinding: { elementId: 'nb2', focus: 0, gap: 1 }, boundElements: [{ id: 'nat-label', type: 'text' }] };
    const tag = { id: 'nat-label', type: 'text', x: 6190, y: 20, width: 40, height: 20, text: 'yes', originalText: 'yes', containerId: 'nat' };
    await seed([box('nb1', 6000, 0), box('nb2', 6300, 0), bound, tag]);
    await tool('move_elements', { ids: ['nb1', 'nb2'], dx: 40, dy: 25 });
    assert.deepEqual([(await find('nat-label')).x, (await find('nat-label')).y], [6230, 45], 'its label moved with it, once');
    // Named along with its shapes, a label moves once and is listed once.
    const named = await tool('move_elements', { ids: ['nb1', 'nb2', 'nat-label'], dx: 10, dy: 0 });
    assert.deepEqual([(await find('nat-label')).x, named.ids.filter(id => id === 'nat-label').length], [6240, 1]);
    await tool('move_elements', { ids: ['nb1', 'nb2'], dx: -10, dy: 0 });
    assert.deepEqual([(await find('nat')).x, (await find('nat')).y], [6160, 55], 'it moved with its two shapes');
    await tool('move_elements', { ids: ['nb1'], dx: 10, dy: 0 });
    assert.equal(Math.round((await find('nat')).x), 6170, 'with one shape left behind, the end on the other goes with it');
    assert.equal(Math.round((await find('nat')).x + (await find('nat')).points[1][0]), 6340, 'and the other end stays');
    assert.deepEqual([(await find('nat-label')).x, (await find('nat-label')).y], [6230, 45], 'the editor places its label again when it opens');
  });

  await check('a browser-saved arrow follows a shape moved by a plain update too, and an elbow one stays at right angles', async () => {
    const binding = id => ({ elementId: id, focus: 0, gap: 1 });
    await seed([box('s1', 7000, 0), box('s2', 7300, 0),
      { id: 'bent', type: 'arrow', x: 7120, y: 30, width: 180, height: 0, elbowed: true, points: [[0, 0], [180, 0]], startBinding: binding('s1'), endBinding: null },
      { id: 'curve', type: 'arrow', x: 7120, y: 40, width: 180, height: 0, points: [[0, 0], [90, -50], [180, 0]], roundness: { type: 2 }, startBinding: binding('s1'), endBinding: null }]);
    await tool('move_elements', { ids: ['s1'], dx: 0, dy: 100 });
    const at = async id => { const a = await find(id); return a.points.map(([x, y]) => [Math.round(a.x + x), Math.round(a.y + y)]); };
    assert.deepEqual(await at('curve'), [[7120, 140], [7210, -10], [7300, 40]]);
    const bent = await at('bent');
    assert.deepEqual([bent[0], bent.at(-1)], [[7120, 130], [7300, 30]]);
    bent.slice(1).forEach((p, i) => assert.ok(p[0] === bent[i][0] || p[1] === bent[i][1], JSON.stringify(bent)));
  });

  await check('a browser-saved arrow keeps its size when both shapes move, and its pinned segment stays its own', async () => {
    const binding = id => ({ elementId: id, focus: 0, gap: 1 });
    await seed([box('p1', 8000, 0), box('p2', 8400, 200)]);
    await fetch(`${base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: [...await scene(),
      { id: 'pin', type: 'arrow', x: 8120, y: 30, width: 280, height: 200, elbowed: true, points: [[0, 0], [100, 0], [100, 200], [280, 200]], fixedSegments: [{ index: 2, start: [100, 0], end: [100, 200] }], startBinding: binding('p1'), endBinding: binding('p2') }] }) });
    const own = a => a.fixedSegments.map(s => assert.deepEqual([s.start, s.end], [a.points[s.index - 1], a.points[s.index]]));
    await tool('move_elements', { ids: ['p1', 'p2'], dx: 0, dy: 100 });
    let pin = await find('pin');
    assert.deepEqual([pin.x, pin.y, pin.width, pin.height], [8120, 130, 280, 200]);
    own(pin);
    await tool('move_elements', { ids: ['p1'], dx: 0, dy: 50 });
    pin = await find('pin');
    assert.equal(pin.fixedSegments[0].start[0], pin.points[1][0]);
    own(pin);
    const drawn = JSON.stringify((await find('pin')).points);
    await fetch(`${base}/api/elements/p1`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ x: (await find('p1')).x }) });
    assert.equal(JSON.stringify((await find('pin')).points), drawn, 'a shape that did not move redraws nothing');
  });

  await check('query_elements pages and narrows what it returns; without options it is the plain list', async () => {
    const total = (await scene()).length;
    const page = await tool('query_elements', { limit: 3, offset: 1, fields: ['type', 'x'] });
    assert.equal(page.total, total);
    assert.equal(page.count, 3);
    assert.deepEqual(Object.keys(page.elements[0]).sort(), ['id', 'type', 'x']);
    assert.equal((await tool('query_elements', {})).length, total);
    await assert.rejects(tool('query_elements', { limit: 0 }));
  });

  await check('fit_to_text grows a shape whose label overflows and leaves a fitting one alone', async () => {
    await seed([
      { id: 'tight', type: 'rectangle', x: 5000, y: 0, width: 60, height: 30, label: { text: 'A rather long label that cannot fit' } },
      { id: 'roomy', type: 'rectangle', x: 5000, y: 200, width: 300, height: 100, label: { text: 'ok' } },
    ]);
    const result = await tool('fit_to_text', { ids: ['tight', 'roomy'] });
    assert.equal(result.fitted.length, 1);
    assert.equal(result.unchanged, 1);
    const grown = await find('tight');
    assert.ok(grown.height > 30 && grown.width >= 60);
    assert.equal((await find('roomy')).width, 300);
    await assert.rejects(tool('fit_to_text', { ids: ['nope'] }), /not found/);
  });

  await check('apply: an id both created and deleted is a replacement, and the reply reads the scene back', async () => {
    await seed([{ id: 'swap', type: 'rectangle', x: 6000, y: 0, width: 50, height: 50 }]);
    const dir = mkdtempSync(join(tmpdir(), 'apply-'));
    const file = join(dir, 'patch.json');
    writeFileSync(file, JSON.stringify({ delete: ['swap'], create: [{ id: 'swap', type: 'rectangle', x: 6000, y: 0, width: 90, height: 90 }] }));
    const out = cli('apply', file);
    assert.deepEqual(out.replaced, ['swap']);
    assert.equal(out.deleted, 0);
    assert.equal((await find('swap')).width, 90);
    assert.equal(out.scene.elements, (await scene()).length);
  });

  await check('apply: text beside a label that only carries style is the label', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'apply-'));
    const file = join(dir, 'patch.json');
    writeFileSync(file, JSON.stringify({ create: [{ id: 'styled', type: 'rectangle', x: 7500, y: 0, width: 90, height: 40, text: 'Words', label: { textAlign: 'left' } }] }));
    cli('apply', file);
    assert.deepEqual((await find('styled')).label, { textAlign: 'left', text: 'Words' });
  });

  await check('apply: a replacement whose create fails puts the original back', async () => {
    await seed([{ id: 'keep', type: 'rectangle', x: 7000, y: 0, width: 50, height: 50 }]);
    const dir = mkdtempSync(join(tmpdir(), 'apply-'));
    const file = join(dir, 'patch.json');
    writeFileSync(file, JSON.stringify({ delete: ['keep'], create: [{ id: 'keep', type: 'rectangle', x: 'bad', y: 0 }] }));
    const run = spawnSync('node', [join(root, 'dist', 'bin.js'), 'apply', file], { env: { ...env, DAIGRAM_NO_AUTOSTART: '1' }, encoding: 'utf8' });
    assert.notEqual(run.status, 0);
    assert.equal((await find('keep')).width, 50);
  });

  await check('fit_to_text skips what is not a box, and grows the frame a grown shape no longer fits in', async () => {
    await tool('add_frame', { name: 'Fit', x: 8000, y: 0, width: 100, height: 60 });
    const frame = (await scene()).find(e => e.name === 'Fit');
    await seed([
      { id: 'in-frame', type: 'rectangle', x: 8010, y: 10, width: 60, height: 30, frameId: frame.id, label: { text: 'A rather long label that cannot fit' } },
      { id: 'free-text', type: 'text', x: 9000, y: 0, width: 20, height: 20, text: 'long free text here' },
    ]);
    const result = await tool('fit_to_text', { ids: ['in-frame', 'free-text'] });
    assert.deepEqual(result.fitted.map(f => f.id), ['in-frame']);
    assert.ok(result.frameGrew);
  });

  await check('customData is kept by the MCP create, batch and update tools, and by the CLI', async () => {
    const intent = (id, kind) => ({ intent: { id, kind } });
    await tool('create_element', { id: 'cd-one', type: 'rectangle', x: 9000, y: 0, width: 80, height: 40, customData: intent('cd-one', 'database') });
    assert.deepEqual((await find('cd-one')).customData, intent('cd-one', 'database'));
    await tool('batch_create_elements', { elements: [{ id: 'cd-two', type: 'rectangle', x: 9200, y: 0, width: 80, height: 40, customData: intent('cd-two', 'queue') }] });
    assert.deepEqual((await find('cd-two')).customData, intent('cd-two', 'queue'));
    await tool('update_element', { id: 'cd-one', customData: intent('cd-one', 'external') });
    assert.deepEqual((await find('cd-one')).customData, intent('cd-one', 'external'));
    await tool('update_element', { id: 'cd-one', x: 9100 });
    assert.deepEqual((await find('cd-one')).customData, intent('cd-one', 'external'), 'an update that does not name it leaves it alone');
    cli('add', '--one', JSON.stringify({ id: 'cd-cli', type: 'rectangle', x: 9400, y: 0, width: 80, height: 40, customData: intent('cd-cli', 'box') }));
    assert.deepEqual((await find('cd-cli')).customData, intent('cd-cli', 'box'));
    await assert.rejects(tool('create_element', { type: 'rectangle', x: 0, y: 0, customData: { note: 'x'.repeat(5000) } }), /4096/);
  });

  await check('a `label` field is refused, not silently ignored, and `text` sets the label', async () => {
    await assert.rejects(tool('update_element', { id: 'cd-one', label: { text: 'x' } }), /"text"/);
    await assert.rejects(tool('create_element', { type: 'rectangle', x: 0, y: 0, label: { text: 'x' } }), /"text"/);
    await tool('update_element', { id: 'cd-one', text: 'named' });
    assert.equal((await find('cd-one')).label?.text, 'named');
  });

  await check('the CLI has the same operations', async () => {
    const wrapped = cli('frame', 'add', 'CliWrap', '--around', 'far', '--padding', '10');
    assert.equal(wrapped.adopted, 1);
    cli('frame', 'adopt', 'F1', '--ids', 'far');
    assert.equal((await find('far')).frameId, (await scene()).find(e => e.name === 'F1').id);
    const moved = cli('arrange', 'move', '--ids', 'far', '--dx', '5', '--dy', '5');
    assert.equal(moved.moved, 1);
    assert.equal(cli('arrange', 'order', '--ids', 'far', '--to', 'back').moved, 1);
    assert.equal((await scene())[0].id, 'far');
    const page = cli('query', '--limit', '2', '--fields', 'type');
    assert.equal(page.count, 2);
    assert.equal(cli('arrange', 'duplicate', '--ids', 'far').count, 1);
  });
} finally {
  child.kill('SIGTERM');
}
process.exit(failed ? 1 : 0);
