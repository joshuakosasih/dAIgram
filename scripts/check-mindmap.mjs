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
await check('the centre is in the middle and every level is further out', () => {
  const [cx, cy] = middle(boxes[0]);
  const far = id => { const [x, y] = middle(byId.get(laid.shapes[id])); return Math.hypot((x - cx) / 1.6, y - cy); };
  for (const edge of edges) assert.ok(far(edge.to) > far(edge.from), `${edge.to} is beyond ${edge.from}`);
  assert.ok(Math.abs(cx - laid.width / 2) < laid.width / 4 && Math.abs(cy - laid.height / 2) < laid.height / 4);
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
await check('many leaves of one node are listed in two columns beyond it, not spread round the map', async () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ id: `f${i}`, label: `Feature number ${i}` }));
  const out = await layoutDiagram({ type: 'mindmap', nodes: [{ id: 'app' }, { id: 'big' }, { id: 'small' }, ...many],
    edges: [{ from: 'app', to: 'big' }, { from: 'app', to: 'small' }, ...many.map(n => ({ from: 'big', to: n.id }))] });
  const at = id => out.elements.find(e => e.id === out.shapes[id]);
  assert.equal(new Set(many.map(n => Math.sign(at(n.id).x - at('big').x))).size, 2);
  for (const arrow of out.elements.filter(e => e.type === 'arrow' && e.customData?.trunk)) assert.ok([0, 2].includes(arrow.customData.sides[0]) && [1, 3].includes(arrow.customData.sides[1]));
  assert.ok(out.width < 900 && out.height < 1800, `${out.width}x${out.height}`);
  for (const [i, a] of many.entries()) for (const b of many.slice(i + 1)) assert.ok(Math.abs(at(a.id).y - at(b.id).y) >= at(a.id).height || Math.abs(at(a.id).x - at(b.id).x) >= at(a.id).width);
});

await check('a node nothing leads to is kept and reported', async () => {
  const out = await layoutDiagram({ type: 'mindmap', nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [{ from: 'a', to: 'b' }] });
  assert.ok(out.shapes.c);
  assert.match(out.warnings.join(), /"c" is not reached/);
});

process.exit(failed ? 1 : 0);
