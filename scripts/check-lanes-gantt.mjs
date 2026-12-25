#!/usr/bin/env node
// Swimlanes and Gantt charts: drawn by layout_diagram, read back (a Gantt's dates from where its bars are) and changed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareDiagrams } from '../dist/core/diagram-compare.js';
import { layoutDiagram } from '../dist/core/diagram-layout.js';
import { layoutGantt } from '../dist/core/gantt-layout.js';
import { ranks } from '../dist/core/swimlane-layout.js';
import { freePort } from './lib/free-port.mjs';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

const lanes = {
  type: 'swimlane',
  nodes: [{ id: 'order', label: 'Order' }, { id: 'check', label: 'Check stock' }, { id: 'ship', label: 'Ship' }, { id: 'note' }],
  groups: [{ id: 'cust', label: 'Customer', nodes: ['order'] }, { id: 'shop', label: 'Shop', nodes: ['check', 'ship'] }],
  edges: [{ from: 'order', to: 'check' }, { from: 'check', to: 'ship' }, { from: 'ship', to: 'order', label: 'again' }]
};
const gantt = {
  type: 'gantt',
  nodes: [{ id: 'a', label: 'Spec', start: '2026-03-02', days: 3 }, { id: 'b', label: 'Build', days: 5 }, { id: 'm', label: 'Done', days: 0 }],
  groups: [{ id: 'work', label: 'Work', nodes: ['b', 'm'] }],
  edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'm' }]
};

await check('a step is as far along as the longest way to it, a way back not counting', () => {
  const rank = ranks(['a', 'b', 'c', 'd'], [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a' }, { from: 'a', to: 'd' }]);
  assert.deepEqual([...rank], [['a', 0], ['b', 1], ['c', 2], ['d', 1]]);
});

await check('a dependency does not drop behind a bar in a row between', () => {
  const { elements } = layoutGantt({ type: 'gantt', nodes: [{ id: 'd', start: '2026-01-05', days: 10 }, { id: 'b', days: 20 }, { id: 'f', days: 15 }], edges: [{ from: 'd', to: 'b' }, { from: 'd', to: 'f' }] });
  const bar = elements.find(e => e.id === 'b');
  for (const arrow of elements.filter(e => e.type === 'arrow' && e.endBinding.elementId === 'f')) {
    const path = arrow.points.map(([x, y]) => [arrow.x + x, arrow.y + y]);
    for (const [i, [x, y]] of path.slice(1).entries()) {
      const [px, py] = path[i];
      assert.ok(!(Math.max(x, px) > bar.x && Math.min(x, px) < bar.x + bar.width && Math.max(y, py) > bar.y && Math.min(y, py) < bar.y + bar.height), JSON.stringify(path));
    }
  }
});

await check('the way round a bar leaves a milestone from its point', () => {
  const { elements } = layoutGantt({ type: 'gantt', nodes: [{ id: 'm', start: '2026-01-05', days: 0 }, { id: 'b', days: 20 }, { id: 'f', days: 15 }], edges: [{ from: 'm', to: 'b' }, { from: 'm', to: 'f' }] });
  const point = elements.find(e => e.id === 'm');
  const arrow = elements.find(e => e.type === 'arrow' && e.endBinding.elementId === 'f');
  assert.deepEqual([arrow.x, arrow.y], [point.x + point.width / 2, point.y + point.height]);
});

await check('a task starts when what it depends on has ended; tasks that depend on each other are reported', () => {
  const laid = layoutGantt(gantt);
  const x = id => laid.elements.find(e => e.id === id).x;
  assert.equal(x('b') - x('a'), 3 * laid.elements.find(e => e.id === 'a').width / 3);
  const loop = layoutGantt({ nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }, { from: 'a', to: 'z' }] });
  for (const word of ['each other', 'not a task']) assert.ok(loop.warnings.some(w => w.includes(word)), loop.warnings.join('; '));
});

await check('an edge to a whole lane is drawn; a loop keeps inside its lane; a group inside a lane is reported', async () => {
  const laid = await layoutDiagram({ ...lanes, edges: [...lanes.edges, { from: 'note', to: 'shop' }] });
  assert.equal(laid.elements.filter(e => e.type === 'arrow').length, lanes.edges.length + 1);
  const loop = await layoutDiagram({ type: 'swimlane', nodes: [{ id: 'a', kind: 'state' }], groups: [{ id: 'l', label: 'L', nodes: ['a', 'm'] }, { id: 'm', label: 'M', nodes: ['a'] }], edges: [{ from: 'a', to: 'a' }] });
  const [a, zone] = ['a', 'l'].map(id => loop.elements.find(e => e.id === id));
  assert.ok(a.y - zone.y >= 40 && zone.y + zone.height - a.y - a.height >= 40, `${a.y - zone.y}`);
  assert.ok(loop.warnings.some(w => w.includes('holds no groups')), loop.warnings.join('; '));
});

await check('section ids do not clash, a repeated dependency is drawn once, and dates years apart are refused', () => {
  const laid = layoutGantt({ nodes: [{ id: 'a' }, { id: 'b' }], groups: [{ id: 'section-2', label: 'One', nodes: ['a'] }, { label: 'Two', nodes: ['b'] }], edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'b' }] });
  assert.equal(new Set(laid.elements.map(e => e.id)).size, laid.elements.length);
  assert.equal(laid.elements.filter(e => e.type === 'arrow').length, 1);
  assert.ok(laid.warnings.some(w => w.includes('drawn once')));
  assert.throws(() => layoutGantt({ nodes: [{ id: 'a', start: '0202-01-01' }, { id: 'b', start: '2026-01-01' }] }), /check the start dates/);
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

  await check('swimlanes are one width, stacked, and a flow runs right across them; they are read back as lanes', async () => {
    await clear();
    const result = await tool('layout_diagram', lanes);
    assert.equal(result.issues, undefined, JSON.stringify(result.issues));
    const all = await scene();
    const zones = all.filter(e => e.customData?.intent?.lane);
    assert.equal(zones.length, 3);
    assert.equal(new Set(zones.map(z => z.width)).size, 1);
    assert.equal(zones[0].y + zones[0].height, zones[1].y);
    const at = id => all.find(e => e.id === id);
    assert.ok(at('order').x < at('check').x && at('check').x < at('ship').x);
    const diagram = await tool('extract_diagram', {});
    assert.equal(diagram.type, 'swimlane');
    assert.deepEqual(diagram.groups.map(g => [g.label, g.nodes.sort()]), [['Customer', ['order']], ['Shop', ['check', 'ship']], ['Other', ['note']]]);
    assert.equal((await tool('diff_diagram', { ...lanes, groups: diagram.groups })).same, true);
  });

  await check('a step added to a lane goes after the step before it, and the lanes stay one width', async () => {
    const before = await scene();
    await tool('update_diagram', { add: { nodes: [{ id: 'bill', label: 'Bill', group: 'Shop' }], edges: [{ from: 'ship', to: 'bill' }] } });
    const all = await scene();
    const at = id => all.find(e => e.id === id);
    assert.ok(at('bill').x > at('ship').x + at('ship').width);
    for (const id of ['order', 'check', 'ship']) assert.equal(at(id).x, before.find(e => e.id === id).x);
    assert.equal(new Set(all.filter(e => e.customData?.intent?.lane).map(z => z.width)).size, 1);
    const shop = (await tool('extract_diagram', {})).groups.find(g => g.label === 'Shop');
    assert.ok(shop.nodes.includes('bill'));
  });

  await check('a Gantt chart is read back with its dates and sections, and a bar that is moved has new dates', async () => {
    await clear();
    const result = await tool('layout_diagram', gantt);
    assert.equal(result.issues, undefined, JSON.stringify(result.issues));
    const diagram = await tool('extract_diagram', {});
    assert.equal(diagram.type, 'gantt');
    assert.deepEqual(diagram.nodes.map(n => [n.id, n.label, n.start, n.days]).sort(), [['a', 'Spec', '2026-03-02', 3], ['b', 'Build', '2026-03-05', 5], ['m', 'Done', '2026-03-10', 0]]);
    assert.deepEqual(diagram.groups.map(g => [g.label, g.nodes.sort()]), [['Work', ['b', 'm']]]);
    assert.deepEqual(diagram.notes, []);
    assert.equal((await tool('diff_diagram', { ...gantt, type: undefined })).same, true);
    const { mermaid } = await tool('extract_diagram', { format: 'mermaid' });
    assert.match(mermaid, /^gantt\n {2}dateFormat YYYY-MM-DD\n {2}Spec :a, 2026-03-02, 3d\n {2}section Work/);
    const bar = (await scene()).find(e => e.id === 'b');
    await tool('move_elements', { ids: ['b'], dx: bar.width / 5 * 2, dy: 0 });
    assert.equal((await tool('extract_diagram', {})).nodes.find(n => n.id === 'b').start, '2026-03-07');
    await assert.rejects(() => tool('update_diagram', { remove: { nodes: ['b'] } }), /Gantt/);
  });
  await check('two Gantt charts are each read from their own axis and names, without warnings', async () => {
    await clear();
    await tool('layout_diagram', gantt);
    await tool('layout_diagram', { type: 'gantt', nodes: [{ id: 'a', label: 'Other', start: '2027-06-01', days: 2 }], groups: [{ id: 'work', label: 'Later', nodes: ['a'] }] });
    const diagram = await tool('extract_diagram', {});
    assert.equal(diagram.type, 'gantt');
    assert.deepEqual(diagram.warnings, []);
    assert.deepEqual(diagram.nodes.filter(n => n.id.startsWith('a')).map(n => [n.label, n.start, n.days]), [['Spec', '2026-03-02', 3], ['Other', '2027-06-01', 2]]);
    assert.deepEqual(diagram.groups.map(g => [g.label, g.nodes.length]), [['Work', 2], ['Later', 1]]);
  });

  await check('a Gantt chart beside another diagram leaves it a flow that can be changed, its own tasks excepted', async () => {
    await clear();
    await tool('layout_diagram', gantt);
    await tool('layout_diagram', { nodes: [{ id: 'x' }, { id: 'y' }], edges: [{ from: 'x', to: 'y' }] });
    const diagram = await tool('extract_diagram', {});
    assert.equal(diagram.type, 'flow');
    assert.ok(diagram.warnings.some(w => w.includes('pass a frame')), diagram.warnings.join('; '));
    await tool('update_diagram', { add: { nodes: [{ id: 'z' }], edges: [{ from: 'y', to: 'z' }] } });
    await assert.rejects(() => tool('update_diagram', { remove: { nodes: ['b'] } }), /Gantt/);
  });

  await check('a step with nothing before it goes past the name of its lane, and only its own swimlane grows', async () => {
    await clear();
    await tool('layout_diagram', lanes);
    await tool('layout_diagram', { type: 'swimlane', nodes: [{ id: 'other' }], groups: [{ id: 'far', label: 'Far', nodes: ['other'] }] });
    const widths = async () => Object.fromEntries((await scene()).filter(e => e.customData?.intent?.lane).map(e => [e.id, e.width]));
    const before = await widths();
    await tool('update_diagram', { add: { nodes: [{ id: 'first', label: 'A first step', group: 'Customer' }] } });
    const all = await scene();
    const title = all.find(e => e.type === 'text' && e.text === 'Customer');
    assert.ok(all.find(e => e.id === 'first').x >= title.x + title.width);
    const after = await widths();
    assert.equal(after.far, before.far);
    assert.equal(new Set(['cust', 'shop'].map(id => after[id])).size, 1);
    assert.ok(after.cust > before.cust);
  });
  await check('a step too tall for its lane is refused before anything is written, and a two-line one stays in it', async () => {
    await clear();
    await tool('layout_diagram', lanes);
    const before = JSON.stringify(await scene());
    await assert.rejects(() => tool('update_diagram', { add: { nodes: [{ id: 'n', kind: 'decision', label: 'Is the order complete and paid for?', group: 'Shop' }], edges: [{ from: 'ship', to: 'n' }] } }), /taller than its lane/);
    assert.equal(JSON.stringify(await scene()), before);
    await tool('update_diagram', { add: { nodes: [{ id: 'two', label: 'Check the order\nand the address', group: 'Shop' }], edges: [{ from: 'ship', to: 'two' }] } });
    const all = await scene();
    const two = all.find(e => e.id === 'two');
    const zones = all.filter(e => e.customData?.intent?.lane);
    const shop = zones.find(z => z.id === 'shop');
    assert.ok(two.y >= shop.y && two.y + two.height <= shop.y + shop.height);
    assert.deepEqual(zones.map(z => [z.id, z.y, z.height]), JSON.parse(before).filter(e => e.customData?.intent?.lane).map(z => [z.id, z.y, z.height]));
  });

  await check('a Gantt chart copied below the first is read against its own axis', async () => {
    await clear();
    const long = { type: 'gantt', nodes: Array.from({ length: 10 }, (_, i) => ({ id: `t${i}`, start: `2026-03-${String(i + 2).padStart(2, '0')}`, days: 3 })) };
    await tool('layout_diagram', long);
    const copy = (await scene()).map(({ boundElements, ...e }) => ({ ...e, id: `copy-${e.id}`, x: e.x + 96, y: e.y + 540 }));
    await fetch(`${base}/api/elements/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: copy }) });
    const starts = (await tool('extract_diagram', {})).nodes.map(n => n.start);
    assert.deepEqual(starts, [...long.nodes, ...long.nodes].map(n => n.start));
  });

  await check('a Gantt section does not take a node on a canvas shared with another diagram', async () => {
    await clear();
    await tool('layout_diagram', gantt);
    await tool('layout_diagram', { nodes: [{ id: 'x' }] });
    const before = JSON.stringify(await scene());
    await assert.rejects(() => tool('update_diagram', { add: { nodes: [{ id: 'z', group: 'Work' }] } }), /Gantt/);
    assert.equal(JSON.stringify(await scene()), before);
  });
  await check('a new label or more rows that would take a step out of its lane are refused before anything is written', async () => {
    await clear();
    await tool('layout_diagram', { ...lanes, nodes: [...lanes.nodes.slice(0, 3), { id: 'note', kind: 'table', label: 't', rows: [{ name: 'id' }] }] });
    const before = JSON.stringify(await scene());
    const long = 'A very long new label that has to wrap over many many lines in a small box '.repeat(2);
    await assert.rejects(() => tool('update_diagram', { change: { nodes: [{ node: 'ship', label: long }] } }), /fit its lane/);
    await assert.rejects(() => tool('update_diagram', { change: { nodes: [{ node: 'note', rows: ['id', 'a', 'b', 'c', 'd', 'e'].map(name => ({ name })) }] } }), /fit its lane/);
    assert.equal(JSON.stringify(await scene()), before);
    await tool('update_diagram', { change: { nodes: [{ node: 'ship', label: 'Send' }] } });
    assert.equal((await tool('extract_diagram', {})).nodes.find(n => n.id === 'ship').label, 'Send');
  });

  await check('a Gantt chart copied beside the first keeps the names of both', async () => {
    await clear();
    await tool('layout_diagram', gantt);
    const drawn = await scene();
    for (const dx of [1100, -1100]) {
      await clear();
      const both = [...drawn, ...drawn.map(e => ({ ...e, id: `copy-${e.id}`, x: e.x + dx }))].map(({ boundElements, ...e }) => e);
      await fetch(`${base}/api/elements/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: both }) });
      const diagram = await tool('extract_diagram', {});
      assert.deepEqual(diagram.nodes.map(n => n.label), ['Spec', 'Build', 'Done', 'Spec', 'Build', 'Done'], `${dx}`);
      assert.deepEqual(diagram.groups.map(g => g.nodes.length), [2, 2], `${dx}`);
    }
  });

  await check('compare reports a task that starts on another day or lasts longer', async () => {
    const draw = start => layoutGantt({ nodes: [{ id: 'a', start: '2026-03-02', days: 3 }, { id: 'b', start, days: 2 }] }).elements;
    const { comparison } = compareDiagrams(draw('2026-03-06'), draw('2026-03-09'));
    assert.deepEqual(comparison.changed.map(c => [c.what, c.before, c.after]), [['start', '2026-03-06', '2026-03-09']]);
  });
  await check('a lane or section member that cannot be drawn is named in the warnings', async () => {
    for (const spec of [lanes, gantt]) {
      await clear();
      const [first, ...rest] = spec.groups;
      const reply = await tool('layout_diagram', { ...spec, groups: [{ ...first, nodes: [...first.nodes, 'typo'] }, ...rest] });
      assert.match(reply.warnings.join('\n'), /left out "typo"/, spec.type);
    }
  });

  await check('bars with no axis for their chart are read as a flow', async () => {
    await clear();
    await tool('layout_diagram', gantt);
    const kept = (await scene()).filter(e => e.customData?.intent?.part !== 'axis').map(({ boundElements, ...e }) => e);
    kept.push({ id: 'stray', type: 'line', x: 0, y: 0, points: [[0, 0], [100, 0]], customData: { intent: { part: 'axis', chart: 'another', from: '2026-01-01', ppd: '10' } } });
    await clear();
    await fetch(`${base}/api/elements/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: kept }) });
    assert.notEqual((await tool('extract_diagram', {})).type, 'gantt');
  });
} finally {
  child.kill('SIGTERM');
}
process.exit(failed ? 1 : 0);
