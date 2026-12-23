#!/usr/bin/env node
// layout_diagram type "mindmap": a tree round its centre, with nothing on top of anything else.
import assert from 'node:assert/strict';
import { layoutDiagram } from '../dist/core/diagram-layout.js';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

const branches = { canvas: 8, share: 4, agents: 6, draw: 5, next: 8 };
const nodes = [{ id: 'app', label: 'daigram' }];
const edges = [];
for (const [branch, leaves] of Object.entries(branches)) {
  nodes.push({ id: branch, label: `The ${branch} area` });
  edges.push({ from: 'app', to: branch });
  for (let i = 0; i < leaves; i++) {
    nodes.push({ id: `${branch}-${i}`, label: i % 3 ? `${branch} ${i}` : `A longer ${branch} feature name ${i}` });
    edges.push({ from: branch, to: `${branch}-${i}`, ...(branch === 'next' ? { style: 'dashed' } : {}) });
  }
}
const laid = await layoutDiagram({ type: 'mindmap', nodes, edges });
const byId = new Map(laid.elements.map(e => [e.id, e]));
const boxes = nodes.map(n => byId.get(laid.shapes[n.id]));
const middle = b => [b.x + b.width / 2, b.y + b.height / 2];

await check('no node covers another', () => {
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) {
    assert.ok(a.x >= b.x + b.width || b.x >= a.x + a.width || a.y >= b.y + b.height || b.y >= a.y + a.height, `${a.id} and ${b.id}`);
  }
});
await check('the centre is in the middle, and every item is nearer its own branch than any other', () => {
  const [cx, cy] = middle(boxes[0]);
  assert.ok(Math.abs(cx - laid.width / 2) < laid.width / 4 && Math.abs(cy - laid.height / 2) < laid.height / 4);
  const near = (a, b) => { const [p, q] = [middle(byId.get(laid.shapes[a])), middle(byId.get(laid.shapes[b]))]; return Math.hypot((p[0] - q[0]) / 1.6, p[1] - q[1]); };
  for (const edge of edges.filter(e => e.from !== 'app')) for (const other of Object.keys(branches)) if (other !== edge.from) assert.ok(near(edge.to, edge.from) < near(edge.to, other), `${edge.to} is nearer ${other}`);
});
await check('a branch has one colour, straight lines, and what is planned is dashed', () => {
  const colour = id => byId.get(laid.shapes[id]).strokeColor;
  assert.equal(colour('canvas'), colour('canvas-1'));
  assert.notEqual(colour('canvas'), colour('share'));
  assert.equal(byId.get(laid.shapes['next-0']).strokeStyle, 'dashed');
  assert.notEqual(byId.get(laid.shapes['canvas-0']).strokeStyle, 'dashed');
  assert.ok(laid.elements.filter(e => e.type === 'arrow').every(e => e.elbowed === false));
  assert.deepEqual(laid.warnings, []);
});
await check('many leaves of one node gather round it, not round the whole map', async () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ id: `f${i}`, label: `Feature number ${i}` }));
  const out = await layoutDiagram({ type: 'mindmap', nodes: [{ id: 'app' }, { id: 'big' }, { id: 'small' }, ...many],
    edges: [{ from: 'app', to: 'big' }, { from: 'app', to: 'small' }, ...many.map(n => ({ from: 'big', to: n.id }))] });
  const at = id => out.elements.find(e => e.id === out.shapes[id]);
  assert.ok(out.width < 3200 && out.height < 2000, `${out.width}x${out.height}`);
  for (const [i, a] of many.entries()) for (const b of many.slice(i + 1)) assert.ok(Math.abs(at(a.id).y - at(b.id).y) >= at(a.id).height || Math.abs(at(a.id).x - at(b.id).x) >= at(a.id).width);
});

await check('several heavy branches, or a crowded centre, still give a clean map of a sensible size', async () => {
  const tree = (branches, leaves, direct = 0) => {
    const nodes = [{ id: 'r' }], edges = [];
    const add = (id, from) => { nodes.push({ id }); edges.push({ from, to: id }); };
    for (let b = 0; b < branches; b++) { add(`b${b}`, 'r'); for (let l = 0; l < leaves; l++) add(`b${b}-${l}`, `b${b}`); }
    for (let d = 0; d < direct; d++) add(`d${d}`, 'r');
    return { type: 'mindmap', nodes, edges };
  };
  for (const [name, spec] of Object.entries({ 'crowded centre': tree(1, 1, 9), '4x9': tree(4, 9), '9x10': tree(9, 10), '4x15': tree(4, 15), '5x18': tree(5, 18), '30 at the centre': tree(1, 1, 30), '1x12 beside 3x2': { ...tree(3, 2), nodes: [...tree(3, 2).nodes, ...tree(1, 12).nodes.slice(1).map(n => ({ id: `x${n.id}` }))], edges: [...tree(3, 2).edges, ...tree(1, 12).edges.map(e => ({ from: e.from === 'r' ? 'r' : `x${e.from}`, to: `x${e.to}` }))] } })) {
    const out = await layoutDiagram(spec);
    assert.ok(out.width < 12000 && out.height < 12000, `${name}: ${out.width}x${out.height}`);
    const boxes = out.elements.filter(e => ['rectangle', 'ellipse'].includes(e.type));
    for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) assert.ok(!(a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height), `${name}: ${a.id} covers ${b.id}`);
  }
});

await check('no line runs through a box, with blooms on the second level too', async () => {
  const names = ['Search', 'Export to PNG', 'Comments', 'Keep chat across canvases', 'Undo'];
  for (const [areas, topics, leaves] of [[1, 2, 6], [3, 2, 6], [2, 3, 9]]) {
    const nodes = [{ id: 'app' }], edges = [];
    const add = (id, from) => { nodes.push({ id, label: names[nodes.length % names.length] }); edges.push({ from, to: id }); };
    for (let a = 0; a < areas; a++) { add(`a${a}`, 'app'); for (let t = 0; t < topics; t++) { add(`a${a}t${t}`, `a${a}`); for (let l = 0; l < leaves; l++) add(`a${a}t${t}l${l}`, `a${a}t${t}`); } }
    const out = await layoutDiagram({ type: 'mindmap', nodes, edges });
    const at = id => out.elements.find(e => e.id === out.shapes[id]);
    const mid = b => [b.x + b.width / 2, b.y + b.height / 2];
    for (const edge of edges) for (const other of nodes.filter(n => n.id !== edge.from && n.id !== edge.to)) {
      const [p, q, box] = [mid(at(edge.from)), mid(at(edge.to)), at(other.id)];
      // Points along the line, a pixel inside the box counting.
      const inside = Array.from({ length: 2000 }, (_, i) => [p[0] + (q[0] - p[0]) * i / 2000, p[1] + (q[1] - p[1]) * i / 2000])
        .some(([x, y]) => x > box.x + 2 && x < box.x + box.width - 2 && y > box.y + 2 && y < box.y + box.height - 2);
      assert.ok(!inside, `${edge.from}->${edge.to} runs through ${other.id} (${areas}x${topics}x${leaves})`);
    }
  }
});

await check('a planned database is dashed in every piece of it', async () => {
  const out = await layoutDiagram({ type: 'mindmap', nodes: [{ id: 'app' }, { id: 'db', kind: 'database' }], edges: [{ from: 'app', to: 'db', style: 'dashed' }] });
  const pieces = out.elements.filter(e => e.type !== 'arrow' && e.type !== 'text' && e.id !== out.shapes.app);
  assert.ok(pieces.length > 1 && pieces.every(e => e.strokeStyle === 'dashed' && e.backgroundColor === 'transparent'));
});

await check('a node nothing leads to is kept and reported', async () => {
  const out = await layoutDiagram({ type: 'mindmap', nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [{ from: 'a', to: 'b' }] });
  assert.ok(out.shapes.c);
  assert.match(out.warnings.join(), /"c" is not reached/);
});

process.exit(failed ? 1 : 0);
