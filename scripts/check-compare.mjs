#!/usr/bin/env node
// Comparing two diagrams: what was added, removed and changed, and the two marked scenes.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareDiagrams } from '../dist/core/diagram-compare.js';
import { freePort } from './lib/free-port.mjs';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

const table = (id, label, rows) => ({ id, label, kind: 'table', rows: rows.map(([name, value]) => ({ name, value })) });
const v1 = { nodes: [table('users', 'users', [['id', 'uuid'], ['email', 'text']]), table('orders', 'orders', [['id', 'uuid'], ['total', 'int'], ['note', 'text']]), { id: 'mail', label: 'Mailer' }], edges: [{ from: 'orders', to: 'users' }, { from: 'users', to: 'mail', label: 'sends' }] };
const v2 = { nodes: [table('users', 'users', [['id', 'uuid'], ['email', 'text']]), table('orders', 'orders', [['id', 'uuid'], ['total', 'numeric'], ['currency', 'text']]), { id: 'pay', label: 'Payments' }], edges: [{ from: 'orders', to: 'users' }, { from: 'pay', to: 'orders' }] };

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', EXPRESS_SERVER_URL: base, DAIGRAM_TUTORIAL: 'off' };
const child = spawn('node', [join(root, 'dist', 'server.js')], { env, stdio: 'ignore' });
const dir = mkdtempSync(join(tmpdir(), 'compare-'));
const cli = args => {
  const run = spawnSync('node', [join(root, 'dist', 'bin.js'), ...args], { env: { ...env, DAIGRAM_NO_AUTOSTART: '1' }, cwd: dir, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
};
const draw = (name, definition) => {
  writeFileSync(join(dir, name), JSON.stringify(definition));
  cli(['layout', name]);
};
const scene = async () => (await (await fetch(`${base}/api/elements`)).json()).elements;
try {
  const deadline = Date.now() + 20000;
  for (;;) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('the server did not start');
    await new Promise(r => setTimeout(r, 100));
  }
  draw('v1.json', v1);
  const before = await scene();
  cli(['snapshot', 'save', 'v1']);
  await fetch(`${base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: [] }) });
  draw('v2.json', v2);
  const after = await scene();

  await check('the same diagram has nothing to report, and nothing in it is coloured', () => {
    const { comparison, scenes } = compareDiagrams(before, before);
    assert.equal(comparison.same, true);
    assert.ok(scenes.after.every(e => e.opacity === 55));
  });

  await check('added, removed and changed are named, rows included', () => {
    const { comparison } = compareDiagrams(before, after);
    assert.deepEqual(comparison.added, { nodes: ['Payments'], edges: ['Payments → orders'], groups: [] });
    assert.deepEqual(comparison.removed, { nodes: ['Mailer'], edges: ['users → Mailer'], groups: [] });
    assert.deepEqual(comparison.changed, [{ name: 'orders', what: 'rows', before: 'total int\nnote text', after: 'total numeric\ncurrency text' }]);
  });

  const box = (id, x, extra = {}) => ({ id, type: 'rectangle', x, y: 0, width: 100, height: 60, label: { text: extra.name ?? id }, ...extra });
  const arrow = (id, from, to, label, extra = {}) => ({ id, type: 'arrow', x: 0, y: 0, points: [[0, 0], [10, 0]], endArrowhead: 'arrow', startBinding: { elementId: from }, endBinding: { elementId: to }, ...(label ? { label: { text: label } } : {}), ...extra });
  const zone = (label, width) => [
    { id: 'zone', type: 'rectangle', x: -20, y: -40, width, height: 130, customData: { intent: { group: 'zone' } } },
    { id: 'zone-label', type: 'text', x: -10, y: -30, width: 60, height: 20, text: label, customData: { intent: { part: 'label', group: 'zone' } } }
  ];

  await check('what an arrow or a group gains is a change, and only the arrow that changed is coloured', () => {
    const ends = [box('a', 0), box('b', 200), box('c', 400)];
    const was = [...ends, arrow('r', 'a', 'b', 'reads'), arrow('w', 'a', 'b', 'writes'), arrow('k', 'b', 'a', 'back'), arrow('one', 'b', 'c'), ...zone('Backend', 340)];
    const is = [...ends, arrow('r', 'a', 'b', 'reads'), arrow('w', 'a', 'b', 'deletes'), arrow('k', 'b', 'a', 'back'), arrow('one', 'b', 'c', '', { startArrowhead: 'arrow' }), ...zone('Payments', 540)];
    const { comparison, scenes } = compareDiagrams(was, is);
    assert.deepEqual(comparison.changed.map(c => [c.name, c.what]), [['a → b', 'label'], ['b → c', 'heads'], ['Backend', 'label'], ['Backend', 'members']]);
    for (const id of ['r', 'k']) assert.equal(scenes.after.find(e => e.id === id).opacity, 55, id);
    assert.equal(scenes.after.find(e => e.id === 'zone-label').strokeColor, '#e8590c', 'the title of a changed group');
  });

  await check('a colour and the evidence of a node are changes, a new commit for the same lines is not', () => {
    const box = (stroke, commit, lines = [1, 2]) => [{ id: 'n', type: 'rectangle', x: 0, y: 0, width: 100, height: 60, strokeColor: stroke, label: { text: 'N' }, customData: { evidence: { grade: 'parsed', file: 'a.sql', lines, commit } } }];
    assert.deepEqual(compareDiagrams(box('#1971c2', 'abcdef1'), box('#1971c2', 'abcdef2')).comparison.changed, []);
    const changed = compareDiagrams(box('#1971c2', 'abcdef1'), box('#e03131', 'abcdef1', [3, 4])).comparison.changed;
    assert.deepEqual(changed.map(c => [c.what, c.before, c.after]), [['colour', 'blue', 'red'], ['evidence', 'parsed a.sql 1-2', 'parsed a.sql 3-4']]);
  });

  await check('a recoloured box that holds texts is a colour change', () => {
    const box = stroke => [{ id: 'n', type: 'rectangle', x: 0, y: 0, width: 300, height: 200, strokeColor: stroke },
      { id: 'one', type: 'text', x: 20, y: 20, width: 40, height: 20, text: 'one' }, { id: 'two', type: 'text', x: 20, y: 60, width: 40, height: 20, text: 'two' }];
    assert.ok(compareDiagrams(box('#1971c2'), box('#e03131')).comparison.changed.some(c => c.what === 'colour'));
  });

  await check('a label that only wraps, and two groups with one id, are not changes', () => {
    const ends = [box('a', 0), box('b', 200)];
    const copy = zone('Copy', 340).map(e => ({ ...e, id: `${e.id}-2`, y: e.y + 300 }));
    const was = [...ends, arrow('r', 'a', 'b', 'sends the order'), ...zone('Backend', 340), ...copy];
    assert.equal(compareDiagrams(was, was).comparison.same, true);
    assert.equal(compareDiagrams(was, [...ends, arrow('r', 'a', 'b', 'sends the\norder'), ...zone('Backend', 340), ...copy]).comparison.same, true);
    assert.equal(compareDiagrams(was, [...ends, arrow('r', 'a', 'b', 'Sends the order'), ...zone('Backend', 340), ...copy]).comparison.same, false, 'case is a change');
  });

  await check('removing one of two nodes with one name reports only that', () => {
    const { comparison } = compareDiagrams([box('x', 0, { name: 'users' }), box('y', 200, { name: 'users' })], [box('y', 200, { name: 'users' })]);
    assert.deepEqual([comparison.removed.nodes, comparison.changed], [['users'], []]);
  });

  await check('each row of a changed table has its own colour, and what stayed is faded', () => {
    const { scenes } = compareDiagrams(before, after);
    const stroke = (elements, id) => elements.find(e => e.id === id);
    assert.equal(stroke(scenes.after, 'orders:row-1').opacity, 100);
    assert.equal(stroke(scenes.after, 'orders:row-2').strokeColor, '#e8590c', 'retyped');
    assert.equal(stroke(scenes.after, 'orders:row-3').strokeColor, '#2f9e44', 'new');
    assert.equal(stroke(scenes.before, 'orders:row-3').strokeColor, '#e03131', 'gone');
    assert.equal(stroke(scenes.before, 'mail').strokeColor, '#e03131');
    assert.equal(stroke(scenes.after, 'users:row-1').opacity, 55);
  });

  await check('with focus, only the changes and their neighbours are drawn, closed up, alike on both sides', () => {
    const at = (id, x) => ({ id, type: 'rectangle', x, y: 0, width: 100, height: 60, label: { text: id } });
    const joins = (id, from, to) => ({ id, type: 'arrow', x: 0, y: 30, points: [[0, 0], [10, 0]], endArrowhead: 'arrow', startBinding: { elementId: from }, endBinding: { elementId: to } });
    const was = [at('a', 0), at('b', 200), at('far', 2000), at('c', 4000), joins('ab', 'a', 'b'), { id: 'note', type: 'text', x: 0, y: 500, width: 40, height: 20, text: 'note' }];
    const is = was.map(e => (e.id === 'c' ? { ...e, label: { text: 'C2' } } : e.id === 'a' ? { ...e, label: { text: 'A2' } } : e));
    const { scenes, comparison } = compareDiagrams(was, is, { focus: true });
    for (const scene of [scenes.before, scenes.after]) {
      assert.deepEqual(scene.map(e => e.id).sort(), ['a', 'ab', 'b', 'c']);
      assert.deepEqual(['a', 'b', 'c'].map(id => scene.find(e => e.id === id).x), [0, 180, 360]);
    }
    assert.deepEqual(comparison, compareDiagrams(was, is).comparison, 'focus changes only the pictures');
    assert.equal(compareDiagrams(was, was, { focus: true }).scenes.after.length, was.length, 'nothing to focus on: the whole scene');
  });

  await check('with around, the boxes lying nearest a change come along', () => {
    const at = (id, x, label = id) => ({ id, type: 'rectangle', x, y: 0, width: 100, height: 60, label: { text: label } });
    const was = [at('far', 0), at('near', 700), at('c', 900), at('next', 1150), at('further', 2000)];
    const is = was.map(e => (e.id === 'c' ? at('c', 900, 'C2') : e));
    const kept = around => compareDiagrams(was, is, { focus: true, around }).scenes.after.map(e => e.id).sort();
    assert.deepEqual(kept(0), ['c']);
    assert.deepEqual(kept(1), ['c', 'near']);
    assert.deepEqual(kept(2), ['c', 'near', 'next']);
    assert.equal(kept(10).length, 5);
  });

  await check('with around, a changed arrow between groups has surroundings too', () => {
    const at = (id, x) => ({ id, type: 'rectangle', x, y: 0, width: 100, height: 60, label: { text: id } });
    const group = (id, x) => ({ id, type: 'rectangle', x, y: -40, width: 160, height: 140, customData: { intent: { group: id } } });
    const scene = said => [group('A', 0), at('p', 20), group('B', 400), at('q', 420), at('z', 800), at('w', 2000),
      { id: 'ab', type: 'arrow', x: 160, y: 30, points: [[0, 0], [240, 0]], endArrowhead: 'arrow', startBinding: { elementId: 'A' }, endBinding: { elementId: 'B' }, label: { text: said } }];
    const kept = around => compareDiagrams(scene('one'), scene('two'), { focus: true, around }).scenes.after.map(e => e.id);
    assert.ok(!kept(0).includes('z'));
    assert.ok(kept(1).includes('z'));
    assert.ok(!kept(1).includes('w'));
  });

  await check('with focus, a changed table is drawn whole', () => {
    const { scenes } = compareDiagrams(before, after, { focus: true });
    const full = compareDiagrams(before, after).scenes;
    const ids = scene => scene.map(e => e.id).sort();
    assert.deepEqual(ids(scenes.after), ids(full.after), 'all of v2 is next to a change');
  });

  await check('with focus, a group an arrow joins is drawn with what it holds', () => {
    const at = (id, x, extra = {}) => ({ id, type: 'rectangle', x, y: 0, width: 100, height: 60, label: { text: id }, ...extra });
    const group = { id: 'g', type: 'rectangle', x: 190, y: -40, width: 320, height: 130, customData: { intent: { group: 'g' } } };
    const was = [at('a', 0), at('b', 200), at('c', 400), at('d', 2000), group];
    const is = [...was, { id: 'ag', type: 'arrow', x: 100, y: 30, points: [[0, 0], [90, 0]], endArrowhead: 'arrow', startBinding: { elementId: 'a' }, endBinding: { elementId: 'g' } }];
    assert.deepEqual(compareDiagrams(was, is, { focus: true }).scenes.after.map(e => e.id).sort(), ['a', 'ag', 'b', 'c', 'g']);
  });

  await check('a frame narrows both sides to what is on it', async () => {
    const box = (id, x, frameId) => ({ id, type: 'rectangle', x, y: 0, width: 100, height: 60, label: { text: id }, ...(frameId ? { frameId } : {}) });
    const frame = { id: 'f', type: 'frame', x: -20, y: -20, width: 200, height: 120, name: 'Core' };
    const res = await fetch(`${base}/api/compare`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ frame: 'Core', before: [frame, box('a', 0, 'f')], after: [frame, box('a', 0, 'f'), box('b', 90, 'f'), box('outside', 900)] }) });
    assert.deepEqual((await res.json()).added.nodes, ['b']);
  });

  await check('an arrow of one point is left out of the pictures', async () => {
    const dot = [box('a', 0), { id: 'dot', type: 'arrow', x: 0, y: 0, points: [[0, 0]] }];
    const res = await fetch(`${base}/api/compare`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ before: dot, after: dot, pictures: true }) });
    const body = await res.json();
    assert.equal(res.status, 200, body.error);
    assert.equal(body.same, true);
  });

  await check('the CLI compares a snapshot or a file with the canvas and writes both pictures', () => {
    const out = cli(['compare', 'v1', '--out', 'new/diff']);
    assert.equal(out.same, false);
    assert.deepEqual(out.pictures, ['new/diff-before.png', 'new/diff-after.png']);
    assert.ok(out.pictures.every(file => existsSync(join(dir, file))));
    writeFileSync(join(dir, 'old.excalidraw'), JSON.stringify({ type: 'excalidraw', elements: before }));
    assert.deepEqual(cli(['compare', 'old.excalidraw']).added.nodes, ['Payments']);
    assert.equal(cli(['compare', 'v1', '--to', 'v1']).same, true);
    assert.throws(() => cli(['compare', 'v1', '--frame', 'nowhere']), /No frame/);
  });

  await check('with focus, a sequence diagram keeps the lifelines of its participants', async () => {
    const sequence = label => ({ type: 'sequence', nodes: ['u', 'v', 'w', 'far'].map(id => ({ id, label: id })), edges: [{ from: 'u', to: 'v', label }, { from: 'v', to: 'w', label: 'b' }, { from: 'w', to: 'far', label: 'c' }] });
    const drawn = async definition => {
      await fetch(`${base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: [] }) });
      draw('seq.json', definition);
      return scene();
    };
    const [was, is] = [await drawn(sequence('a')), await drawn(sequence('changed'))];
    const kept = compareDiagrams(was, is, { focus: true }).scenes.after;
    const lifelines = scene => scene.filter(e => e.customData?.intent?.part === 'lifeline').length;
    assert.equal(lifelines(was), 4);
    assert.equal(lifelines(kept), 3, 'the changed two and their neighbour, not the one further off');
    // A second drawing on the canvas with the same participant ids, as a second layout leaves it.
    const copy = was.map(e => ({ ...e, id: `d2-${e.id}`, x: e.x + 3000, containerId: e.containerId && `d2-${e.containerId}`, groupIds: (e.groupIds ?? []).map(g => `d2-${g}`), ...(e.start ? { start: { id: `d2-${e.start.id}` } } : {}), ...(e.end ? { end: { id: `d2-${e.end.id}` } } : {}), ...(e.startBinding ? { startBinding: { ...e.startBinding, elementId: `d2-${e.startBinding.elementId}` } } : {}), ...(e.endBinding ? { endBinding: { ...e.endBinding, elementId: `d2-${e.endBinding.elementId}` } } : {}) }));
    const two = compareDiagrams([...was, ...copy], [...is, ...copy], { focus: true }).scenes.after;
    assert.equal(lifelines(two), 3, 'none of the other drawing');
  });

  // After the last fetch: it blocks this process for long enough that the server drops the idle connection.
  await check('thousands of groups over the same nodes are compared in seconds, with short member lists', () => {
    const many = (n, make) => Array.from({ length: n }, (_, i) => make(i));
    const boxes = many(2500, i => box(`n${i}`, 0));
    const zones = many(2500, i => ({ id: `z${i}`, type: 'rectangle', x: -10, y: -10, width: 130, height: 90, customData: { intent: { group: `g${i}` } } }));
    const started = Date.now();
    assert.equal(compareDiagrams([...boxes, ...zones], [...boxes, ...zones]).comparison.same, true);
    const { comparison } = compareDiagrams([...boxes, ...zones], [...boxes.slice(1), ...zones]);
    assert.ok(Date.now() - started < 20_000, `${Date.now() - started} ms`);
    assert.equal(comparison.changed.length, 2500);
    assert.match(comparison.changed[0].before, /^n0, .* and 2450 more$/);
  });
} finally {
  child.kill();
}
process.exit(failed ? 1 : 0);
