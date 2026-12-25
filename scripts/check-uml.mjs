#!/usr/bin/env node
// State machines, UML class diagrams and groups inside groups: drawn by layout_diagram, read back, compared and changed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeArrowAround, spreadParallel } from '../dist/core/arrow-routing.js';
import { compareDiagrams } from '../dist/core/diagram-compare.js';
import { prepareElement } from '../dist/core/normalize.js';
import { layoutDiagram } from '../dist/core/diagram-layout.js';
import { freePort } from './lib/free-port.mjs';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

const state = {
  nodes: [{ id: 's', kind: 'start' }, { id: 'cart', kind: 'state', label: 'Cart' }, { id: 'pay', kind: 'state', label: 'Awaiting payment' }, { id: 'e', kind: 'end' }],
  edges: [{ from: 's', to: 'cart' }, { from: 'cart', to: 'cart', label: 'add item' }, { from: 'cart', to: 'pay', label: 'checkout' }, { from: 'pay', to: 'cart', label: 'edit' }, { from: 'pay', to: 'e', label: 'paid' }]
};
const classes = {
  nodes: [
    { id: 'shape', kind: 'class', label: 'Shape', rows: [{ name: 'area()', value: 'number', marker: '+' }] },
    { id: 'circle', kind: 'class', label: 'Circle', rows: [{ name: 'radius', value: 'number', marker: '-' }, { name: 'area()', value: 'number', marker: '+' }] },
    { id: 'canvas', kind: 'class', label: 'Canvas' }
  ],
  edges: [{ from: 'circle', to: 'shape', relation: 'inheritance' }, { from: 'canvas', to: 'shape', relation: 'aggregation', label: '0..*' }]
};
const nested = {
  nodes: [{ id: 'web' }, { id: 'api' }, { id: 'worker' }],
  edges: [{ from: 'web', to: 'api' }, { from: 'api', to: 'worker' }],
  groups: [{ id: 'system', label: 'System', nodes: ['web', 'backend'] }, { id: 'backend', label: 'Backend', nodes: ['api', 'worker'] }]
};
const boxed = (inner, outer) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;

await check('a group inside a group is drawn inside it; a group in itself, or an edge to what it holds, is left out', async () => {
  const laid = await layoutDiagram(nested);
  const at = id => laid.elements.find(e => e.id === id);
  assert.ok(boxed(at('backend'), at('system')) && boxed(at('api'), at('backend')) && boxed(at('web'), at('system')) && !boxed(at('web'), at('backend')));
  assert.ok(laid.elements.indexOf(at('system')) < laid.elements.indexOf(at('backend')), 'the outer zone is drawn first');
  const bad = await layoutDiagram({ nodes: [{ id: 'a' }], groups: [{ id: 'x', label: 'X', nodes: ['y', 'a'] }, { id: 'y', label: 'Y', nodes: ['x'] }, { id: 'z', label: 'Z', nodes: ['z'] }] });
  for (const word of ['inside itself', 'no nodes']) assert.ok(bad.warnings.some(w => w.includes(word)), bad.warnings.join('; '));
  const joined = await layoutDiagram({ ...nested, edges: [{ from: 'system', to: 'api' }] });
  assert.ok(joined.warnings.some(w => w.includes('its own members')));
});

await check('a title wider than what its group holds widens the zone, whether it holds one marker or two', async () => {
  for (const ids of [['s'], ['s', 't']]) {
    const laid = await layoutDiagram({ nodes: ids.map(id => ({ id, kind: 'start' })), groups: [{ label: 'A rather long group title', nodes: ids }] });
    const [zone, title] = ['group-1', 'group-1-label'].map(id => laid.elements.find(e => e.id === id));
    assert.ok(title.x + title.width <= zone.x + zone.width, `${ids.length}: ${title.x + title.width} > ${zone.x + zone.width}`);
  }
});

await check('a straight arrow is not slid off the outline of a diamond to clear a label', async () => {
  const shape = (id, type, x, y) => ({ id, type, x, y, width: 160, height: 100 });
  const arrow = (id, from, to, label) => ({ id, type: 'arrow', x: 0, y: 0, elbowed: true, start: { id: from }, end: { id: to }, label: { text: label } });
  for (const type of ['diamond', 'ellipse']) {
    const a = shape('a', type, 0, 0), b = shape('b', type, 0, 300);
    const arrows = [arrow('one', 'a', 'b', 'a longer label'), arrow('two', 'b', 'a', 'another label')];
    const all = new Map([a, b, ...arrows].map(e => [e.id, e]));
    for (const each of arrows) routeArrowAround(each, all.get(each.start.id), all.get(each.end.id), all.values());
    spreadParallel(arrows, all);
    for (const each of arrows) assert.ok(Math.abs(each.x - 80) <= 16, `${type}: ${each.x}`);
  }
});

await check('compare tells inheritance from implementation, and marks the title of a copied group whose id is taken', async () => {
  const draw = async spec => (await layoutDiagram(spec)).elements.map((e, i) => prepareElement({ ...e, id: e.id ?? `arrow-${i}` }));
  const related = relation => draw({ nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ from: 'a', to: 'b', relation, style: 'dashed' }] });
  const { comparison } = compareDiagrams(await related('inheritance'), await related('implementation'));
  assert.deepEqual(comparison.changed.map(c => [c.what, c.before, c.after]), [['relation', 'inheritance', 'implementation']]);

  const group = await draw({ nodes: [{ id: 'a' }], groups: [{ id: 'g', label: 'Zone', nodes: ['a'] }] });
  const copy = group.map(e => ({ ...e, id: `copy-${e.id}`, x: e.x + 2000, ...(e.containerId ? { containerId: `copy-${e.containerId}` } : {}) }));
  const { scenes } = compareDiagrams(group, [...group, ...copy]);
  const stroke = id => scenes.after.find(e => e.id === id);
  assert.deepEqual([stroke('copy-g-label').strokeColor, stroke('copy-g-label').opacity], [stroke('copy-g').strokeColor, stroke('copy-g').opacity]);
  assert.notEqual(stroke('copy-g-label').opacity, stroke('g-label').opacity);
});

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const child = spawn('node', [join(root, 'dist', 'server.js')], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', EXPRESS_SERVER_URL: base, ENABLE_CANVAS_SYNC: 'true' }, stdio: 'ignore' });
const tool = async (name, args) => {
  const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  const result = JSON.parse((await res.text()).split('\n').find(l => l.startsWith('data: ')).slice(6)).result;
  if (result.isError) throw new Error(result.content[0].text);
  const text = result.content[0].text;
  return text.includes('{') ? JSON.parse(text.slice(text.indexOf('{'))) : text;
};
const scene = async () => (await (await fetch(`${base}/api/elements`)).json()).elements.filter(e => !e.isDeleted);
const clear = () => fetch(`${base}/api/elements/clear`, { method: 'DELETE' });

try {
  const deadline = Date.now() + 20000;
  for (;;) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('the server did not start');
    await new Promise(r => setTimeout(r, 100));
  }

  await check('a state machine has its markers and a loop from a state to itself, and is read back and compared', async () => {
    await clear();
    const result = await tool('layout_diagram', state);
    assert.equal(result.warnings, undefined);
    assert.equal(result.issues, undefined, JSON.stringify(result.issues));
    const all = await scene();
    const loop = all.find(e => e.type === 'arrow' && e.start.id === 'cart' && e.end.id === 'cart');
    assert.equal(loop.points.length, 5);
    const diagram = await tool('extract_diagram', {});
    assert.deepEqual(diagram.nodes.map(n => [n.id, n.kind]).sort(), [['cart', 'state'], ['e', 'end'], ['pay', 'state'], ['s', 'start']]);
    assert.equal(diagram.edges.length, 5);
    assert.deepEqual(diagram.warnings, []);
    assert.equal((await tool('diff_diagram', state)).same, true);
    const { mermaid } = await tool('extract_diagram', { format: 'mermaid' });
    assert.equal((await tool('diff_diagram', { mermaid })).same, true);
  });

  await check('the loop follows its state, and a state added later joins without moving the rest', async () => {
    const before = (await scene()).find(e => e.id === 'cart');
    await tool('move_elements', { ids: ['cart'], dx: -300, dy: 0 });
    const all = await scene();
    const loop = all.find(e => e.type === 'arrow' && e.start.id === 'cart' && e.end.id === 'cart');
    assert.ok(Math.abs(loop.x - (before.x - 300 + before.width)) <= before.width);
    await tool('update_diagram', { add: { nodes: [{ id: 'paid', kind: 'state', label: 'Paid' }], edges: [{ from: 'pay', to: 'paid', label: 'ok' }, { from: 'paid', to: 'paid', label: 'retry' }] } });
    const after = await scene();
    assert.equal(after.find(e => e.id === 'pay').x, all.find(e => e.id === 'pay').x);
    assert.equal((await tool('extract_diagram', {})).edges.length, 7);
  });

  await check('a class diagram has its compartments, the supertype on top and UML arrowheads, read back as relations', async () => {
    await clear();
    const result = await tool('layout_diagram', classes);
    assert.equal(result.issues, undefined, JSON.stringify(result.issues));
    const all = await scene();
    assert.ok(all.find(e => e.id === 'shape').y < all.find(e => e.id === 'circle').y, 'the supertype is above');
    assert.ok(all.some(e => e.id === 'circle:rule') && !all.some(e => e.id === 'shape:rule'));
    const diagram = await tool('extract_diagram', {});
    assert.deepEqual(diagram.nodes.find(n => n.id === 'circle').body, ['- radius: number', '', '+ area(): number']);
    assert.deepEqual(diagram.edges.map(e => [e.from, e.to, e.relation, e.both]).sort(), [['canvas', 'shape', 'aggregation', undefined], ['circle', 'shape', 'inheritance', undefined]]);
    assert.equal((await tool('diff_diagram', classes)).same, true);
    const changed = await tool('diff_diagram', { ...classes, edges: [classes.edges[0], { ...classes.edges[1], relation: 'composition' }] });
    assert.deepEqual(changed.changedEdges.map(e => [e.what, e.defined, e.canvas]), [['relation', 'composition', 'aggregation']]);
    await tool('update_diagram', { add: { nodes: [{ id: 'square', kind: 'class', label: 'Square' }], edges: [{ from: 'square', to: 'shape', relation: 'implementation' }] } });
    assert.equal((await tool('extract_diagram', {})).edges.find(e => e.from === 'square').relation, 'implementation');
  });

  await check('groups inside groups are read back with their parent, written as nested subgraphs and compared', async () => {
    await clear();
    await tool('layout_diagram', nested);
    const diagram = await tool('extract_diagram', {});
    assert.deepEqual(diagram.groups.map(g => [g.id, g.parent, [...g.nodes].sort()]), [['system', undefined, ['api', 'web', 'worker']], ['backend', 'system', ['api', 'worker']]]);
    assert.equal((await tool('diff_diagram', nested)).same, true);
    const { mermaid } = await tool('extract_diagram', { format: 'mermaid' });
    assert.match(mermaid, /subgraph g1\["System"\]\n {4}web\["web"\]\n {4}subgraph g2\["Backend"\]\n {6}api/);
  });
  await check('inheritance drawn dashed and implementation drawn dotted or solid are read back as what they are', async () => {
    for (const [relation, style] of [['inheritance', 'dashed'], ['implementation', 'dotted'], ['implementation', 'solid']]) {
      await clear();
      const spec = { ...classes, edges: [{ from: 'circle', to: 'shape', relation, style }] };
      await tool('layout_diagram', spec);
      assert.equal((await tool('extract_diagram', {})).edges[0].relation, relation, `${relation} ${style}`);
      assert.equal((await tool('diff_diagram', spec)).same, true, `${relation} ${style}`);
    }
  });

  await check('two drawings whose groups share ids are read with ids of their own, and written as Mermaid', async () => {
    await clear();
    await tool('layout_diagram', nested);
    const first = await scene();
    const copy = first.filter(e => e.type !== 'arrow').map(e => ({ ...e, id: `copy-${e.id}`, x: e.x + 2000, boundElements: null }));
    await fetch(`${base}/api/elements/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: copy }) });
    const diagram = await tool('extract_diagram', {});
    assert.equal(new Set(diagram.groups.map(g => g.id)).size, 4);
    const { mermaid } = await tool('extract_diagram', { format: 'mermaid' });
    assert.equal(mermaid.match(/subgraph/g).length, 4);
  });
  await check('the labels of a state machine that goes back and forth do not lie on each other', async () => {
    await clear();
    await tool('layout_diagram', {
      nodes: [{ id: 's', kind: 'start' }, ...['idle', 'run', 'pause', 'fail'].map(id => ({ id, kind: 'state' })), { id: 'x', kind: 'end' }],
      edges: [['s', 'idle'], ['idle', 'run', 'start()'], ['run', 'run', 'tick'], ['run', 'pause', 'pause()'], ['pause', 'run', 'resume()'], ['run', 'fail', 'error'], ['fail', 'idle', 'reset()'], ['run', 'x', 'finish'], ['pause', 'idle', 'stop()']]
        .map(([from, to, label]) => ({ from, to, label }))
    });
    const { issues } = await tool('check_layout', {});
    assert.deepEqual(issues.filter(i => i.kind === 'label-crossed'), []);
  });
} finally {
  child.kill('SIGTERM');
}
process.exit(failed ? 1 : 0);
