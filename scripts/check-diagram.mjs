#!/usr/bin/env node
// layout_diagram: the layout on its own, then drawn through the MCP tool, a frame and the CLI.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { layoutDiagram } from '../dist/core/diagram-layout.js';
import { checkLayout } from '../dist/core/layout-check.js';
import { freePort } from './lib/free-port.mjs';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

const erd = {
  direction: 'right',
  nodes: [
    { id: 'users', kind: 'table', label: 'users', rows: [{ name: 'id', value: 'uuid', marker: 'PK' }, { name: 'email', value: 'text' }] },
    { id: 'orders', kind: 'table', label: 'orders', rows: [{ name: 'id', value: 'uuid', marker: 'PK' }, { name: 'user_id', value: 'uuid', marker: 'FK' }, { name: 'total', value: 'numeric' }] },
    { id: 'sample', kind: 'json', label: 'orders row (example)', json: { id: '7f3a', total: 42.5 } },
  ],
  edges: [{ from: 'orders', to: 'users', label: 'many-to-one' }, { from: 'sample', to: 'orders', style: 'dotted' }],
};
const flow = {
  nodes: [{ id: 'start', kind: 'terminator', label: 'Request' }, { id: 'a', label: 'Check A' }, { id: 'b', label: 'Check B' },
    { id: 'both', kind: 'decision', label: 'A and B?' }, { id: 'ok', label: 'Serve' }, { id: 'no', label: 'Reject', color: 'red' }],
  groups: [{ label: 'Independent checks', nodes: ['a', 'b'] }],
  edges: [{ from: 'start', to: 'a' }, { from: 'start', to: 'b' }, { from: 'a', to: 'both' }, { from: 'b', to: 'both' }, { from: 'both', to: 'ok', label: 'Yes' }, { from: 'both', to: 'no', label: 'No' }],
};
const centre = (laid, id) => { const e = laid.elements.find(x => x.id === id); return [e.x + e.width / 2, e.y + e.height / 2]; };

await check('a long question in a diamond is wrapped so the diamond is not a wide flat sliver, and a label with its own line breaks is left alone', async () => {
  const laid = await layoutDiagram({ nodes: [{ id: 'q', kind: 'decision', label: 'MCP tools in the tool list of this agent?' }, { id: 'p', kind: 'decision', label: 'First line\nsecond line' }], edges: [] });
  const [q, p] = ['q', 'p'].map(id => laid.elements.find(e => e.id === id));
  assert.ok(q.width / q.height <= 2.6, `${Math.round(q.width)}x${Math.round(q.height)}`);
  assert.equal(q.text.replace(/\s+/g, ' '), 'MCP tools in the tool list of this agent?');
  assert.equal(p.text, 'First line\nsecond line');
  assert.deepEqual(checkLayout(laid.elements).issues.filter(i => i.kind === 'text-overflow' || i.kind === 'oversized'), []);
});

await check('what cannot be drawn is left out and reported, and the rest is drawn', async () => {
  const laid = await layoutDiagram({
    nodes: [{ id: 'a' }, { id: 'a' }, { id: 'b' }],
    edges: [{ from: 'a', to: 'zzz' }, { from: 'a', to: 'a' }, { from: 'a', to: 'b' }, { from: 'a', to: 'b' }],
    groups: [{ label: 'g', nodes: ['nope', 'a'] }, { label: 'h', nodes: ['a'] }, { label: 'empty', nodes: ['nope'] }],
  });
  assert.deepEqual(Object.keys(laid.shapes).sort(), ['a', 'b']);
  assert.equal(laid.elements.filter(e => e.type === 'arrow').length, 1);
  assert.equal(laid.elements.filter(e => e.type === 'rectangle' && e.id?.startsWith('group-')).length, 1);
  for (const word of ['listed twice', '"zzz"', 'to itself', 'two groups', 'no nodes', 'drawn once']) assert.ok(laid.warnings.some(w => w.includes(word)), word);
});

await check('shapes with no arrows are wrapped into rows, at the top and inside a group, and a joined diagram keeps its layout', async () => {
  const nodes = Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, kind: 'table', label: `table_${i}`, rows: [{ name: 'id', value: 'uuid' }] }));
  const ids = nodes.map(n => n.id);
  const screenLike = laid => assert.ok(laid.width / laid.height > 1 && laid.width / laid.height < 2.5, `${laid.width}x${laid.height}`);
  for (const direction of [undefined, 'right']) screenLike(await layoutDiagram({ nodes, direction }));

  const grouped = await layoutDiagram({ nodes: [...nodes, { id: 'x' }], groups: [{ id: 'g', label: 'G', nodes: ids }], edges: [{ from: 'x', to: 'g' }] });
  const zone = grouped.elements.find(e => e.id === 'g');
  assert.ok(zone.width / zone.height > 1 && zone.width / zone.height < 2.5, `${zone.width}x${zone.height}`);
  for (const id of ids) {
    const e = grouped.elements.find(x => x.id === id);
    assert.ok(e.x > zone.x && e.y > zone.y + 30 && e.x + e.width < zone.x + zone.width && e.y + e.height < zone.y + zone.height, `${id} is inside the group`);
  }

  const chain = { nodes: ['a', 'b', 'c'].map(id => ({ id })), edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }] };
  const alone = await layoutDiagram(chain);
  const mixed = await layoutDiagram({ ...chain, nodes: [...chain.nodes, ...nodes] });
  screenLike(mixed);
  for (const id of ['a', 'b', 'c']) assert.deepEqual(centre(mixed, id), centre(alone, id), `${id} has not moved`);
  assert.deepEqual(checkLayout(mixed.elements.filter(e => e.type !== 'arrow')).issues.filter(i => i.kind === 'overlap' || i.kind === 'cramped'), []);
});

await check('ids that would clash get a number added, whatever builds them', async () => {
  const laid = await layoutDiagram({ nodes: [{ id: 'a', kind: 'table', rows: [] }, { id: 'a-header' }, { id: 'group-1' }, { id: 'b' }], groups: [{ label: 'Z', nodes: ['b'] }] });
  const ids = laid.elements.map(e => e.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes('a-header') && ids.includes('a-header-2') && ids.includes('group-1-2'));
});

await check('ids already on the canvas make the diagram take a prefix', async () => {
  const laid = await layoutDiagram({ nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ from: 'a', to: 'b' }] }, new Set(['a']));
  assert.equal(laid.idPrefix, 'd2-');
  assert.ok(laid.elements.every(e => !e.id || e.id.startsWith('d2-')));
  assert.ok(laid.warnings.some(w => w.includes('d2-')));
});

await check('a json value that is huge or nested too deeply is trimmed, and long lines are cut', async () => {
  const huge = await layoutDiagram({ nodes: [{ id: 'j', kind: 'json', json: 'x'.repeat(200000) }] });
  assert.ok(huge.elements.find(e => e.id === 'j-body').text.length < 5000);
  let deep = {};
  for (let i = 0; i < 200000; i++) deep = { d: deep };
  await layoutDiagram({ nodes: [{ id: 'j', kind: 'json', json: deep }] });
  const laid = await layoutDiagram({ nodes: [{ id: 'j', kind: 'json', json: { text: 'y'.repeat(5000) } }] });
  assert.ok(laid.elements.find(e => e.id === 'j-body').text.split('\n').every(line => line.length <= 101));
});

await check('the most the tool accepts is laid out in a few seconds', async () => {
  const nodes = Array.from({ length: 100 }, (_, i) => ({ id: `n${i}`, label: `Node ${i}` }));
  const edges = Array.from({ length: 200 }, (_, i) => ({ from: `n${i % 100}`, to: `n${(i * 7 + 13) % 100 === i % 100 ? (i + 1) % 100 : (i * 7 + 13) % 100}`, label: 'x' }))
    .filter((e, i, all) => all.findIndex(o => o.from === e.from && o.to === e.to) === i);
  const groups = Array.from({ length: 20 }, (_, g) => ({ label: `G${g}`, nodes: nodes.slice(g * 5, g * 5 + 5).map(n => n.id) }));
  const started = Date.now();
  await layoutDiagram({ nodes, edges, groups });
  assert.ok(Date.now() - started < 20000, `${Date.now() - started} ms`);
});

await check('the direction decides the flow: down puts a target below its source, right puts it to the right', async () => {
  const spec = { nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ from: 'a', to: 'b' }] };
  const down = await layoutDiagram(spec);
  assert.ok(centre(down, 'b')[1] > centre(down, 'a')[1] + 60 && Math.abs(centre(down, 'b')[0] - centre(down, 'a')[0]) < 5);
  const right = await layoutDiagram({ ...spec, direction: 'right' });
  assert.ok(centre(right, 'b')[0] > centre(right, 'a')[0] + 100);
});

await check('shapes are sized to their labels, and a table is an outer shape, a header and a row for each column, in one group; a step or json card has a body', async () => {
  const laid = await layoutDiagram({ nodes: [{ id: 'short', label: 'A' }, { id: 'long', label: 'A fairly long label for a box' }, { id: 't', kind: 'table', label: 'users', rows: [{ name: 'id', value: 'uuid', marker: 'PK' }] }] });
  const w = id => laid.elements.find(e => e.id === id).width;
  assert.ok(w('long') > w('short') + 100);
  for (const part of ['t', 't-header', 't:row-1']) assert.ok(laid.elements.some(e => e.id === part), part);
  assert.equal(laid.shapes.t, 't');
  assert.match(laid.elements.find(e => e.id === 't:row-1').label.text, /PK id\s+uuid/);
  assert.equal(laid.elements.find(e => e.id === 't:row-1').label.textAlign, 'left');
  const table = laid.elements.filter(e => e.customData?.intent?.id === 't' || e.id.startsWith('t:'));
  assert.ok(table.length >= 3 && table.every(e => e.groupIds?.[0] === 't:card'), 'one group, so it is picked up as one');
});

await check('an edge can end at a group, and one between a group and its own member is left out', async () => {
  const laid = await layoutDiagram({
    nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    groups: [{ id: 'box', label: 'Box', nodes: ['b', 'c'] }, { id: 'none', label: 'None', nodes: ['nope'] }],
    edges: [{ from: 'a', to: 'box' }, { from: 'box', to: 'b' }, { from: 'a', to: 'none' }]
  });
  const arrows = laid.elements.filter(e => e.type === 'arrow');
  assert.deepEqual(arrows.map(a => [a.startElementId, a.endElementId]), [['a', 'box']]);
  assert.ok(laid.elements.some(e => e.id === 'box') && laid.warnings.some(w => w.includes('own members')) && laid.warnings.some(w => w.includes('"none" has no nodes')));
});

await check('a group keeps the id it was given, and an edge to it joins it, whatever else wanted that id', async () => {
  const laid = await layoutDiagram({
    nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'card', kind: 'table', rows: [{ name: 'id' }] }],
    groups: [{ label: 'First', nodes: ['a'] }, { id: 'group-1', label: 'Second', nodes: ['b'] }, { id: 'card-header', label: 'Third', nodes: ['card'] }],
    edges: [{ from: 'c', to: 'group-1' }, { from: 'a', to: 'group-1' }, { from: 'c', to: 'card-header' }]
  });
  const zoneOf = label => laid.elements.find(e => e.type === 'text' && e.text === label).id.replace(/-label$/, '');
  assert.equal(zoneOf('Second'), 'group-1');
  assert.equal(zoneOf('Third'), 'card-header');
  assert.notEqual(zoneOf('First'), 'group-1');
  assert.deepEqual(laid.elements.filter(e => e.type === 'arrow').map(a => [a.startElementId, a.endElementId]).sort(), [['a', 'group-1'], ['c', 'card-header'], ['c', 'group-1']]);
});

await check('a node can link to another node of the diagram, a frame or an element on the canvas, and a link to nothing is reported', async () => {
  const laid = await layoutDiagram({
    idPrefix: 'p-',
    nodes: [{ id: 'a', link: 'b' }, { id: 'b', kind: 'table', rows: [{ name: 'id' }], link: 'Overview' }, { id: 'c', link: 'nowhere' },
      { id: 'd', label: 'Login page', link: 'y' }, { id: 'x', label: 'y' }, { id: 'y', link: 'login PAGE' }]
  }, new Set(), new Map([['Overview', 'frame-1']]));
  const linkOf = id => laid.elements.find(e => e.id === id)?.link;
  assert.equal(linkOf('p-a'), '?element=p-b');
  assert.equal(linkOf('p-b'), '?element=frame-1');
  assert.equal(linkOf('p-c'), undefined);
  assert.equal(linkOf('p-d'), '?element=p-y', 'an id comes before a label');
  assert.equal(linkOf('p-y'), '?element=p-d', 'a label names a node too');
  assert.ok(laid.warnings.some(w => w.includes('"nowhere"')));
});

await check('database, queue, cloud and person are drawn as grouped pieces around a box that holds the label, sized against the default box', async () => {
  const laid = await layoutDiagram({ idPrefix: 'p-', nodes: [{ id: 'box', label: 'Box' }, { id: 'db', kind: 'database', label: 'DB' }, { id: 'q', kind: 'queue', label: 'Queue' }, { id: 'c', kind: 'cloud', label: 'Cloud' }, { id: 'u', kind: 'person', label: 'User' }] });
  const el = id => laid.elements.find(e => e.id === id);
  const [box, db, q, c, u] = ['p-box', 'p-db', 'p-q', 'p-c', 'p-u'].map(el);
  assert.deepEqual([box.width, box.height], [120, 60]);
  assert.ok(db.width < box.width && db.height > box.height, 'a cylinder is narrower and taller');
  assert.ok(q.width === box.width, 'a queue is as wide');
  assert.ok(c.width === box.width && c.height > box.height, 'a cloud is as wide and taller');
  for (const [id, kind] of [['p-db', 'database'], ['p-q', 'queue'], ['p-c', 'cloud'], ['p-u', 'person']]) {
    const main = el(id);
    assert.equal(main.customData.intent.kind, kind);
    assert.ok(main.label.strokeColor, 'the label has a colour of its own');
    const pieces = laid.elements.filter(e => e.id !== id && e.groupIds?.[0] === main.groupIds[0]);
    assert.ok(pieces.length >= 1 && pieces.every(e => e.customData.intent.part === 'shape'), `${kind} has pieces that only draw`);
  }
  assert.ok(u.width >= 80 && laid.elements.find(e => e.id === 'p-u:body').width === 72, 'a person keeps the width of a person');
  assert.equal((await layoutDiagram({ nodes: [{ id: 'a', kind: 'person', label: 'Administrator of the whole system' }] })).elements.find(e => e.id === 'a:body').width, 72);
});

await check('a diagram with cards, groups and labelled arrows has no layout problems of its own', async () => {
  for (const spec of [erd, flow]) {
    const laid = await layoutDiagram(spec);
    const arrows = laid.elements.filter(e => e.type === 'arrow');
    assert.equal(arrows.length, spec.edges.length);
    const shapesOnly = laid.elements.filter(e => e.type !== 'arrow');
    const report = checkLayout(shapesOnly.map(e => ({ ...e, width: e.width, height: e.height })));
    assert.deepEqual(report.issues.filter(i => i.kind !== 'text-overflow'), [], JSON.stringify(report.issues));
  }
});

await check('an id prefix is put on every element and every arrow end, and the shapes map keeps the plain ids', async () => {
  const laid = await layoutDiagram({ ...flow, idPrefix: 'v2-' });
  assert.ok(laid.elements.filter(e => e.id).every(e => e.id.startsWith('v2-')));
  const arrow = laid.elements.find(e => e.type === 'arrow');
  assert.match(arrow.startElementId, /^v2-/);
  assert.equal(laid.shapes.start, 'v2-start');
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
  return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
};
const scene = async () => (await (await fetch(`${base}/api/elements`)).json()).elements;
try {
  const deadline = Date.now() + 20000;
  for (;;) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('the server did not start');
    await new Promise(r => setTimeout(r, 100));
  }

  await check('the tool draws it: shapes, bound and routed arrows, no layout problems, and the reply maps nodes to shapes', async () => {
    const result = await tool('layout_diagram', erd);
    assert.deepEqual(Object.keys(result.shapes).sort(), ['orders', 'sample', 'users']);
    const els = await scene();
    const arrow = els.find(e => e.type === 'arrow' && e.start?.id === 'orders');
    assert.equal(arrow.end.id, 'users');
    assert.equal(arrow.elbowed, true);
    assert.equal(arrow.label?.text, 'many-to-one');
    assert.deepEqual(result.issues ?? [], []);
  });

  await check('a second diagram gets a prefix of its own when ids clash, and sits beside the first', async () => {
    const again = await tool('layout_diagram', erd);
    assert.equal(again.idPrefix, 'd2-');
    assert.ok(again.warnings.length > 0);
    const before = await scene();
    const rightEdge = Math.max(...before.map(e => e.x + (e.width ?? 0)));
    await tool('layout_diagram', { ...flow, idPrefix: 'f-' });
    const placed = (await scene()).find(e => e.id === 'f-start');
    assert.ok(placed.x >= rightEdge, `${placed.x} < ${rightEdge}`);
  });

  await check('on a frame it is drawn relative to the frame, held to it, and the frame grows to hold it', async () => {
    await tool('add_frame', { name: 'Alpha', width: 300, height: 200 });
    const result = await tool('layout_diagram', { ...flow, idPrefix: 'g-', frame: 'Alpha' });
    const frame = (await scene()).find(e => e.type === 'frame' && e.name === 'Alpha');
    const shape = (await scene()).find(e => e.id === 'g-start');
    assert.equal(shape.frameId, frame.id);
    assert.ok(shape.x >= frame.x && shape.y >= frame.y);
    assert.ok(result.frameGrew, 'the frame grew');
    assert.match(result.note, /frame grew to/, 'and the reply says so, with what to do');
    assert.ok(result.ids.includes('g-start') && result.ids.length === result.count, 'it lists everything it made, arrows too');
    await tool('delete_elements', { ids: result.ids });
    assert.equal((await scene()).filter(e => e.id.startsWith('g-') || e.frameId === frame.id).length, 0, 'deleting those ids takes the diagram back whole');
  });

  await check('a sequence diagram whose messages pass other lifelines has nothing to fix', async () => {
    await fetch(`${base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: [] }) });
    await tool('layout_diagram', { type: 'sequence', nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [{ from: 'a', to: 'c', label: 'over b' }, { from: 'c', to: 'a' }] });
    const report = await tool('check_layout', {});
    assert.deepEqual(report.issues.filter(i => i.kind === 'arrow-crosses-shape'), []);
  });

  await check('a right-angled arrow with points written as objects, and no fixed point, is imported', async () => {
    const rect = (id, x) => ({ id, type: 'rectangle', x, y: 0, width: 100, height: 60 });
    const arrow = { id: 'obj', type: 'arrow', x: 100, y: 30, elbowed: true, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], startBinding: { elementId: 'l', focus: 0, gap: 4 }, endBinding: { elementId: 'r', focus: 0, gap: 4 } };
    await tool('import_scene', { data: JSON.stringify({ elements: [rect('l', 0), rect('r', 200), arrow] }), mode: 'replace' }).catch(e => { if (!(e instanceof SyntaxError)) throw e; }); // it answers in words
    const stored = (await scene()).find(e => e.id === 'obj');
    assert.deepEqual(stored.startBinding.fixedPoint, [1, 0.5001]);
  });

  await check('the CLI draws a diagram from a file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'diagram-'));
    const file = join(dir, 'd.json');
    writeFileSync(file, JSON.stringify({ ...flow, idPrefix: 'c-' }));
    const cli = spawnSync('node', [join(root, 'dist', 'bin.js'), 'layout', file], { env: { ...env, DAIGRAM_NO_AUTOSTART: '1' }, encoding: 'utf8' });
    assert.equal(cli.status, 0, cli.stderr);
    assert.ok(JSON.parse(cli.stdout).count > 6);
    assert.ok((await scene()).some(e => e.id === 'c-start'));
  });

  await check('a position far away is pulled in, and too many nodes are still refused', async () => {
    await assert.rejects(tool('layout_diagram', { nodes: Array.from({ length: 101 }, (_, i) => ({ id: `m${i}` })) }));
    await tool('layout_diagram', { nodes: [{ id: 'far' }], x: 1e6, idPrefix: 'far-' });
    assert.ok((await scene()).find(e => e.id === 'far-far').x < 30000);
  });

  await check('an empty diagram and an unusable id are refused before anything is drawn; a bad edge is only reported', async () => {
    const before = (await scene()).length;
    await assert.rejects(tool('layout_diagram', { nodes: [{ id: 'bad id!' }] }));
    await assert.rejects(tool('layout_diagram', { nodes: [] }));
    assert.equal((await scene()).length, before);
    const result = await tool('layout_diagram', { nodes: [{ id: 'x' }], edges: [{ from: 'x', to: 'nope' }], idPrefix: 'bad-' });
    assert.ok(result.warnings.some(w => w.includes('nope')));
  });

  await check('an arrow to a group is read back as an edge to its id, and a diff finds it', async () => {
    const spec = { nodes: [{ id: 'a' }, { id: 'c' }], groups: [{ id: 'g', label: 'G', nodes: ['a'] }], edges: [{ from: 'c', to: 'g' }] };
    await fetch(`${base}/api/elements/clear`, { method: 'DELETE' });
    await tool('layout_diagram', spec);
    const read = await tool('extract_diagram', {});
    assert.deepEqual(read.edges.map(e => [e.from, e.to]), [['c', 'g']]);
    assert.equal(read.warnings?.length ?? 0, 0);
    const diff = await tool('diff_diagram', spec);
    assert.equal(diff.same, true, JSON.stringify(diff));
    assert.match((await tool('extract_diagram', { format: 'mermaid' })).mermaid, /\bc -->\s+g1\b/, 'a subgraph is named in the Mermaid arrow');
  });
} finally {
  child.kill('SIGTERM');
}
process.exit(failed ? 1 : 0);
