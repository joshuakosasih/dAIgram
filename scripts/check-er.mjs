#!/usr/bin/env node
// ER diagrams: Mermaid erDiagram read and drawn as tables with crow's feet, read back with cardinality, written as Mermaid, compared.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEr } from '../dist/core/mermaid-er.js';
import { freePort } from './lib/free-port.mjs';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

const SOURCE = `erDiagram
  CUSTOMER ||--o{ ORDER : places
  ORDER ||--|{ LINE_ITEM : contains
  PRODUCT |o..o{ LINE_ITEM : "appears in"
  CUSTOMER {
    uuid id PK
    string email UK "login"
  }
  LINE_ITEM {
    uuid order_id PK, FK
    int qty
  }
  p["Product"] {
    string name
  }`;

await check('a Mermaid ER diagram is read: entities with attributes and keys, relationships with cardinality at each end and dashed non-identifying lines', () => {
  const read = parseEr(SOURCE);
  const node = id => read.nodes.find(n => n.id === id);
  assert.deepEqual(node('CUSTOMER').rows, [{ name: 'id', value: 'uuid', marker: 'PK' }, { name: 'email', value: 'string', marker: 'UK' }]);
  assert.deepEqual(node('LINE_ITEM').rows[0], { name: 'order_id', value: 'uuid', marker: 'PK,FK' });
  assert.deepEqual(node('p'), { id: 'p', label: 'Product', kind: 'table', rows: [{ name: 'name', value: 'string' }] });
  assert.deepEqual(read.edges.map(e => [e.from, e.to, e.label, e.style, e.cardinality.from, e.cardinality.to]), [
    ['CUSTOMER', 'ORDER', 'places', undefined, 'one', 'zero-or-many'],
    ['ORDER', 'LINE_ITEM', 'contains', undefined, 'one', 'one-or-many'],
    ['PRODUCT', 'LINE_ITEM', 'appears in', 'dashed', 'zero-or-one', 'zero-or-many']
  ]);
  assert.deepEqual(read.warnings, []);
});

await check('Mermaid spellings of the ER symbols are read on either side, with an unquoted alias, other dashed lines and a semicolon in a label', () => {
  const read = parseEr('erDiagram\n  A o|--|{ B : x\n  A }o.-o| C : "x;y"\n  p[Person] {\n    int id PK\n  }');
  assert.deepEqual(read.edges.map(e => [e.cardinality.from, e.cardinality.to, e.style, e.label]), [['zero-or-one', 'one-or-many', undefined, 'x'], ['zero-or-many', 'zero-or-one', 'dashed', 'x;y']]);
  assert.deepEqual([read.nodes.find(n => n.id === 'p').label, read.warnings], ['Person', []]);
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

  await check('create_from_mermaid draws the tables with a crow\'s foot at each end, joined to the tables', async () => {
    await clear();
    const result = await tool('create_from_mermaid', { mermaidDiagram: SOURCE });
    assert.equal(result.success, true);
    const all = await scene();
    const arrows = all.filter(e => e.type === 'arrow');
    assert.equal(arrows.length, 3);
    const places = arrows.find(a => a.customData.intent.cardinalityTo === 'zero-or-many' && a.customData.intent.cardinalityFrom === 'one' && a.start.id === 'CUSTOMER');
    assert.deepEqual([places.startArrowhead, places.endArrowhead], ['crowfoot_one', 'crowfoot_many']);
    assert.ok(arrows.every(a => a.start?.id && a.end?.id));
    assert.ok(all.find(e => e.id === 'p').customData.intent.kind === 'table');
  });

  await check('extract_diagram reads an ER diagram with the cardinality of each end, and writes it back as Mermaid that reads the same', async () => {
    const diagram = await tool('extract_diagram', {});
    assert.equal(diagram.type, 'er');
    assert.deepEqual(diagram.edges.map(e => [e.from, e.to, e.cardinality.from, e.cardinality.to]).sort(), [['CUSTOMER', 'ORDER', 'one', 'zero-or-many'], ['ORDER', 'LINE_ITEM', 'one', 'one-or-many'], ['PRODUCT', 'LINE_ITEM', 'zero-or-one', 'zero-or-many']].sort());
    assert.equal(diagram.edges.filter(e => e.both).length, 0);
    const { mermaid } = await tool('extract_diagram', { format: 'mermaid' });
    assert.match(mermaid, /^erDiagram/);
    const again = parseEr(mermaid);
    assert.deepEqual(again.edges.map(e => [e.cardinality.from, e.cardinality.to, e.style]), parseEr(SOURCE).edges.map(e => [e.cardinality.from, e.cardinality.to, e.style]));
    assert.deepEqual(again.nodes.find(n => n.id === 'CUSTOMER').rows, parseEr(SOURCE).nodes.find(n => n.id === 'CUSTOMER').rows);
  });

  await check('diff_diagram compares the canvas with ER text, including the cardinality', async () => {
    assert.equal((await tool('diff_diagram', { mermaid: SOURCE })).same, true);
    const changed = await tool('diff_diagram', { mermaid: SOURCE.replace('CUSTOMER ||--o{ ORDER', 'CUSTOMER ||--|{ ORDER') });
    assert.equal(changed.same, false);
    assert.deepEqual(changed.changedEdges.map(e => [e.what, e.defined, e.canvas]), [['cardinality', 'to: one-or-many', 'to: zero-or-many']]);
  });

  await check('layout_diagram and update_diagram take a cardinality on an edge', async () => {
    await clear();
    await tool('layout_diagram', {
      nodes: [{ id: 'users', kind: 'table', label: 'users', rows: [{ name: 'id', value: 'uuid', marker: 'PK' }] }, { id: 'posts', kind: 'table', label: 'posts', rows: [{ name: 'id', value: 'uuid', marker: 'PK' }] }],
      edges: [{ from: 'users', to: 'posts', label: 'writes', cardinality: { from: 'one', to: 'zero-or-many' } }]
    });
    await tool('update_diagram', { add: { nodes: [{ id: 'tags', kind: 'table', label: 'tags' }], edges: [{ from: 'posts', to: 'tags', cardinality: { from: 'zero-or-many', to: 'zero-or-many' } }] } });
    const diagram = await tool('extract_diagram', {});
    assert.deepEqual(diagram.edges.map(e => [e.from, e.to, e.cardinality.from, e.cardinality.to]), [['users', 'posts', 'one', 'zero-or-many'], ['posts', 'tags', 'zero-or-many', 'zero-or-many']]);
  });

  await check('an edge with a cardinality at one end stays in its direction, and names that sanitise alike stay apart in the Mermaid text', async () => {
    await clear();
    await tool('layout_diagram', {
      nodes: [{ id: 'order-item', kind: 'table', label: 'order-item' }, { id: 'order_item', kind: 'table', label: 'order_item' }],
      edges: [{ from: 'order-item', to: 'order_item', cardinality: { from: 'one' } }]
    });
    const diagram = await tool('extract_diagram', {});
    assert.equal(diagram.type, 'er');
    assert.deepEqual([diagram.edges[0].from, diagram.edges[0].to, diagram.edges[0].cardinality], ['order-item', 'order_item', { from: 'one' }]);
    const { mermaid } = await tool('extract_diagram', { format: 'mermaid' });
    assert.match(mermaid, /order_item_2/);
    assert.equal((await tool('diff_diagram', { nodes: [{ id: 'order-item' }, { id: 'order_item' }], edges: [{ from: 'order-item', to: 'order_item', cardinality: { from: 'one' } }] })).same, true);
    const changed = await tool('diff_diagram', { nodes: [{ id: 'order-item' }, { id: 'order_item' }], edges: [{ from: 'order-item', to: 'order_item', cardinality: { from: 'one-or-many' } }] });
    assert.deepEqual(changed.changedEdges.map(e => e.what), ['cardinality']);
  });

  await check('an ER diagram with too many attributes or no entities is shortened or refused with a message', async () => {
    await clear();
    const rows = Array.from({ length: 65 }, (_, i) => `    int c${i}`).join('\n');
    const result = await tool('create_from_mermaid', { mermaidDiagram: `erDiagram\n  BIG {\n${rows}\n  }` });
    assert.ok(result.warnings.some(w => /more than 60 attributes/.test(w)));
    await assert.rejects(() => tool('create_from_mermaid', { mermaidDiagram: 'erDiagram\n' }), /no entities/);
  });
} finally {
  child.kill('SIGTERM');
}
process.exit(failed ? 1 : 0);
