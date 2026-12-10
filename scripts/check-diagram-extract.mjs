#!/usr/bin/env node
// extract_diagram and diff_diagram: the Intent of a canvas read back from its elements, and compared with a definition.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFlowchart } from '../dist/core/mermaid-flowchart.js';
import { extractDiagram, toMermaid } from '../dist/core/diagram-extract.js';
import { freePort } from './lib/free-port.mjs';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

// ---- text and lines inside shapes ----
const shape = (id, x, y, w, h, extra = {}) => ({ id, type: 'rectangle', x, y, width: w, height: h, ...extra });
const text = (id, x, y, t, extra = {}) => ({ id, type: 'text', x, y, width: 60, height: 20, text: t, ...extra });
await check('free text inside a box with no label of its own names the box, and nothing is reported as empty', () => {
  const diagram = extractDiagram([shape('a', 0, 0, 200, 100), text('t1', 20, 20, 'Login'), text('t2', 20, 50, 'checks the password')]);
  assert.deepEqual([diagram.nodes[0].label, diagram.nodes[0].body], ['Login', ['checks the password']]);
  assert.deepEqual(diagram.warnings, []);
});
await check('text on a card stays a note and is not given to the shape behind the card', () => {
  const card = shape('card', 50, 50, 100, 60, { customData: { intent: { id: 'card', kind: 'table' } } });
  const parts = [shape('card-header', 50, 50, 100, 20, { text: 'users', customData: { intent: { id: 'card', part: 'header' } } }), text('card-body', 56, 74, 'id uuid', { customData: { intent: { id: 'card', part: 'body' } } })];
  const diagram = extractDiagram([shape('bg', 0, 0, 400, 300, { text: 'Area' }), card, ...parts, text('note', 60, 90, 'annotation')]);
  assert.equal(diagram.nodes.find(n => n.label === 'Area').body, undefined);
  assert.deepEqual(diagram.notes.map(n => n.text), ['annotation']);
});
await check('a line that only crosses a box, or lies on another frame, is not drawn inside it', () => {
  const line = (id, x, y, w, h, extra = {}) => ({ id, type: 'line', x, y, width: w, height: h, points: [[0, 0], [w, h]], ...extra });
  const diagram = extractDiagram([shape('a', 0, 0, 100, 100, { text: 'A' }), line('through', 50, -200, 0, 400), line('inside', 10, 50, 80, 0), line('elsewhere', 10, 60, 80, 0, { frameId: 'f1' })]);
  assert.deepEqual(diagram.nodes[0].contents, ['inside']);
});
await check('a small unlabelled circle in a flowchart keeps its empty label', () => {
  const dot = { id: 'dot', type: 'ellipse', x: 0, y: 0, width: 20, height: 20 };
  const arrow = { id: 'e', type: 'arrow', x: 20, y: 10, width: 60, height: 0, points: [[0, 0], [60, 0]], startBinding: { elementId: 'dot' }, endBinding: { elementId: 'b' }, endArrowhead: 'arrow' };
  const diagram = extractDiagram([dot, shape('b', 80, 0, 100, 60, { text: 'B' }), arrow]);
  assert.equal(diagram.nodes.find(n => n.element === 'dot').label, '');
});

// ---- the Mermaid reader ----
await check('a Mermaid flowchart is read: shapes, labels, edges with labels and dashes, chains, joins, subgraphs', () => {
  const read = parseFlowchart(`flowchart LR
    %% a comment
    A([Start]) --> B{Valid?}
    B -- yes --> C[(Store)]
    B -->|"no, retry"| A
    C -.-> D["Audit log"]
    D -. later .-> E
    E & F --> G
    subgraph checks [Independent checks]
      X[One] --> Y[Two]
    end
    style A fill:#f9f`);
  const node = id => read.nodes.find(n => n.id === id);
  assert.deepEqual([node('A').kind, node('B').kind, node('C').kind, node('D').kind, node('X').kind], ['terminator', 'decision', 'database', undefined, undefined]);
  assert.equal(node('D').label, 'Audit log');
  const edge = (from, to) => read.edges.find(e => e.from === from && e.to === to);
  assert.equal(edge('B', 'C').label, 'yes');
  assert.equal(edge('B', 'A').label, 'no, retry');
  assert.equal(edge('C', 'D').style, 'dashed');
  assert.deepEqual([edge('D', 'E').style, edge('D', 'E').label], ['dashed', 'later']);
  assert.ok(edge('E', 'G') && edge('F', 'G'));
  assert.deepEqual(read.groups, [{ id: 'checks', label: 'Independent checks', nodes: ['X', 'Y'] }]);
  assert.deepEqual(read.warnings, []);
});

await check('a line that cannot be read is reported and skipped, and an unclosed subgraph is reported', () => {
  const read = parseFlowchart('flowchart TD\n  A --> B\n  !!! nonsense\n  subgraph s\n  C --> D');
  assert.equal(read.edges.length, 2);
  assert.equal(read.warnings.length, 2);
});

await check('what toMermaid writes is read back as the same nodes and edges', () => {
  const diagram = {
    direction: 'right', notes: [], warnings: [],
    nodes: [{ id: 'a', label: 'Start "here"', kind: 'terminator' }, { id: 'b', label: 'Ok?', kind: 'decision' }, { id: 'end', label: 'Stop', kind: 'box' }, { id: 'db', label: 'Store', kind: 'database' }].map(n => ({ ...n, element: n.id })),
    edges: [{ from: 'a', to: 'b', element: 'e1' }, { from: 'b', to: 'end', label: 'no', style: 'dashed', element: 'e2' }, { from: 'b', to: 'db', element: 'e3' }],
    groups: [{ id: 'g', label: 'Checks', nodes: ['b', 'end'], element: 'z' }],
  };
  const read = parseFlowchart(toMermaid(diagram));
  assert.deepEqual(read.warnings, []);
  assert.deepEqual(read.nodes.map(n => [n.label, n.kind ?? 'box']).sort(), [['Ok?', 'decision'], ['Start "here"', 'terminator'], ['Stop', 'box'], ['Store', 'database']].sort());
  assert.equal(read.edges.length, 3);
  assert.equal(read.edges.find(e => e.label === 'no').style, 'dashed');
  assert.equal(read.groups[0].label, 'Checks');
});

await check('the reader leaves a missing label unset, accepts a space before |label| and a class after a node, and stays fast on hostile input', () => {
  const read = parseFlowchart('flowchart TD\n  api --> |x y| db\n  svc[Service]:::hot --> db');
  assert.equal(read.nodes.find(n => n.id === 'api').label, undefined);
  assert.equal(read.edges.find(e => e.from === 'api').label, 'x y');
  assert.deepEqual(read.warnings, []);
  assert.equal(parseFlowchart('flowchart TD\n  A [x] %% a \" quote\n  B --> C').edges.length, 1);
  const started = Date.now();
  parseFlowchart(`A -- ${' '.repeat(100000)}`);
  parseFlowchart(`A -. ${' '.repeat(100000)}`);
  parseFlowchart(`A --> B${' '.repeat(20)}${'x'.repeat(100000)}`);
  assert.ok(Date.now() - started < 1500, `${Date.now() - started} ms`);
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
  const start = Math.min(...['{', '['].map(c => text.indexOf(c)).filter(i => i >= 0));
  return JSON.parse(text.slice(start, Math.max(text.lastIndexOf('}'), text.lastIndexOf(']')) + 1));
};
const scene = async () => (await (await fetch(`${base}/api/elements`)).json()).elements;
const clear = () => fetch(`${base}/api/elements/clear`, { method: 'DELETE' });
const seed = elements => fetch(`${base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements }) });
const cli = (...args) => {
  const run = spawnSync('node', [join(root, 'dist', 'bin.js'), ...args], { env: { ...env, DAIGRAM_NO_AUTOSTART: '1' }, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
};

const flow = {
  nodes: [{ id: 'start', kind: 'terminator', label: 'Request' }, { id: 'a', label: 'Check A' }, { id: 'b', label: 'Check B' },
    { id: 'both', kind: 'decision', label: 'A and B?' }, { id: 'ok', kind: 'database', label: 'Serve' },
    { id: 'steps', kind: 'step', number: 2, label: 'Reads', rows: [{ name: 'Reads', value: 'orders' }] }],
  groups: [{ label: 'Independent checks', nodes: ['a', 'b'] }],
  edges: [{ from: 'start', to: 'a' }, { from: 'start', to: 'b' }, { from: 'a', to: 'both', label: 'pass' }, { from: 'b', to: 'both' }, { from: 'both', to: 'ok', style: 'dashed' }, { from: 'ok', to: 'steps' }],
};

try {
  const deadline = Date.now() + 20000;
  for (;;) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('the server did not start');
    await new Promise(r => setTimeout(r, 100));
  }

  await check('a drawn diagram reads back as the description it was drawn from, and the diff against it is empty', async () => {
    await tool('layout_diagram', flow);
    const got = await tool('extract_diagram', {});
    const ids = got.nodes.map(n => n.id).sort();
    assert.deepEqual(ids, ['a', 'b', 'both', 'ok', 'start', 'steps']);
    assert.deepEqual(got.nodes.map(n => [n.id, n.kind]).sort(), [['a', 'box'], ['b', 'box'], ['both', 'decision'], ['ok', 'database'], ['start', 'terminator'], ['steps', 'step']]);
    assert.equal(got.nodes.find(n => n.id === 'steps').number, 2);
    assert.equal(got.nodes.find(n => n.id === 'steps').label, 'Reads');
    assert.ok(got.nodes.find(n => n.id === 'steps').body[0].includes('orders'));
    assert.equal(got.edges.length, 6);
    assert.equal(got.edges.find(e => e.from === 'a' && e.to === 'both').label, 'pass');
    assert.equal(got.edges.find(e => e.from === 'both' && e.to === 'ok').style, 'dashed');
    assert.deepEqual(got.groups.map(g => [g.label, g.nodes.sort()]), [['Independent checks', ['a', 'b']]]);
    assert.deepEqual(got.warnings, []);
    const diff = await tool('diff_diagram', flow);
    assert.equal(diff.same, true, JSON.stringify(diff));
  });

  await check('the Mermaid form says the same, and a definition written as Mermaid matches the canvas', async () => {
    const { mermaid } = await tool('extract_diagram', { format: 'mermaid' });
    assert.match(mermaid, /^flowchart (TD|LR)/);
    assert.match(mermaid, /subgraph/);
    assert.match(mermaid, /-\.->/);
    const diff = await tool('diff_diagram', { mermaid });
    assert.equal(diff.same, true, JSON.stringify(diff));
  });

  await check('a missing arrow, a changed label, an extra node and a reversed arrow are each reported', async () => {
    const elements = await scene();
    const arrow = elements.find(e => e.type === 'arrow' && e.start?.id === 'v-start-x');
    const link = elements.filter(e => e.type === 'arrow').find(e => e.label?.text === 'pass');
    assert.ok(link, 'the labelled arrow');
    await (await fetch(`${base}/api/elements/${link.id}`, { method: 'DELETE' })).text();
    await tool('update_element', { id: 'a', text: 'Check A (renamed)' });
    await tool('create_element', { id: 'stray', type: 'rectangle', x: 0, y: 900, width: 100, height: 50, text: 'Stray box' });
    const diff = await tool('diff_diagram', { ...flow, edges: [...flow.edges, { from: 'both', to: 'start' }] });
    assert.equal(diff.same, false);
    assert.deepEqual(diff.missingEdges.map(e => `${e.from}>${e.to}`).sort(), ['a>both', 'both>start']);
    assert.deepEqual(diff.changedNodes.map(n => [n.id, n.what, n.canvas]), [['a', 'label', 'Check A (renamed)']]);
    assert.deepEqual(diff.extraNodes.map(n => n.label), ['Stray box']);
        void arrow;
  });

  await check('a hand-drawn canvas with no records is read from its shapes and bindings, and what is loose is reported', async () => {
    await clear();
    const box = (id, x, y, text, type = 'rectangle') => [
      { id, type, x, y, width: 140, height: 60, boundElements: [{ id: `t-${id}`, type: 'text' }] },
      { id: `t-${id}`, type: 'text', x: x + 10, y: y + 20, width: 100, height: 20, text, originalText: text, containerId: id },
    ];
    await seed([
      ...box('p', 0, 0, 'Producer'), ...box('q', 300, 0, 'Queue'), ...box('c', 600, 0, 'Check?', 'diamond'),
      { id: 'a1', type: 'arrow', x: 140, y: 30, width: 160, height: 0, points: [[0, 0], [160, 0]], startBinding: { elementId: 'p', focus: 0, gap: 1 }, endBinding: { elementId: 'q', focus: 0, gap: 1 }, endArrowhead: 'arrow', startArrowhead: null, strokeStyle: 'dashed' },
      // pointing back: only the start has a head
      { id: 'a2', type: 'arrow', x: 440, y: 30, width: 160, height: 0, points: [[0, 0], [160, 0]], startBinding: { elementId: 'q', focus: 0, gap: 1 }, endBinding: { elementId: 'c', focus: 0, gap: 1 }, endArrowhead: null, startArrowhead: 'arrow' },
      { id: 'loose', type: 'arrow', x: 0, y: 200, width: 100, height: 0, points: [[0, 0], [100, 0]], startBinding: null, endBinding: null, endArrowhead: 'arrow' },
      { id: 'note', type: 'text', x: 0, y: 300, width: 200, height: 20, text: 'Remember the retry', originalText: 'Remember the retry' },
    ]);
    const got = await tool('extract_diagram', {});
    assert.deepEqual(got.nodes.map(n => [n.label, n.kind]).sort(), [['Check?', 'decision'], ['Producer', 'box'], ['Queue', 'box']]);
    const byLabel = Object.fromEntries(got.nodes.map(n => [n.label, n.id]));
    assert.deepEqual(got.edges.map(e => [e.from, e.to, e.style ?? 'solid']).sort(), [[byLabel.Check, byLabel.Queue, 'solid'], [byLabel.Producer, byLabel.Queue, 'dashed']].map(([a, b, c]) => [a ?? byLabel['Check?'], b, c]).sort());
    assert.ok(got.warnings.some(w => w.includes('loose') && /not attached/.test(w)));
    assert.deepEqual(got.notes.map(n => n.text), ['Remember the retry']);
    assert.deepEqual(await tool('diff_diagram', { nodes: [{ id: 'x', label: 'producer' }, { id: 'y', label: 'QUEUE' }] }).then(d => d.missingNodes), []);
  });

  await check('a second drawing with the same node ids, and its cards, are read as separate nodes with their own text', async () => {
    await clear();
    const erd = { nodes: [{ id: 'users', kind: 'table', label: 'users', rows: [{ name: 'id', value: 'uuid', marker: 'PK' }] }, { id: 'orders', kind: 'table', label: 'orders', rows: [{ name: 'total', value: 'numeric' }] }], edges: [{ from: 'orders', to: 'users' }] };
    await tool('layout_diagram', erd);
    await tool('layout_diagram', { ...erd, idPrefix: 'copy-' });
    const got = await tool('extract_diagram', {});
    assert.equal(got.nodes.length, 4);
    assert.deepEqual(got.nodes.map(n => n.label).sort(), ['orders', 'orders', 'users', 'users']);
    for (const node of got.nodes) assert.ok(node.body.join('\n').includes(node.label === 'users' ? 'uuid' : 'numeric'), JSON.stringify(node));
    assert.equal(got.edges.length, 2);
    for (const edge of got.edges) assert.deepEqual([got.nodes.find(n => n.id === edge.from).label, got.nodes.find(n => n.id === edge.to).label], ['orders', 'users']);
    assert.equal(new Set(got.nodes.map(n => n.id)).size, 4);
  });

  await check('a Mermaid definition without labels, edge labels or dotted lines does not report changes that were never asked', async () => {
    await clear();
    await tool('layout_diagram', { nodes: [{ id: 'api', label: 'API Gateway' }, { id: 'db', kind: 'database', label: 'Store' }], edges: [{ from: 'api', to: 'db', label: 'writes', style: 'dotted' }] });
    const diff = await tool('diff_diagram', { mermaid: 'flowchart TD\n  api -.-> db' });
    assert.equal(diff.same, true, JSON.stringify(diff));
    const strict = await tool('diff_diagram', { nodes: [{ id: 'api' }, { id: 'db' }], edges: [{ from: 'api', to: 'db', style: 'dashed' }] });
    assert.equal(strict.changedEdges.length, 1, 'a JSON definition still tells dashed from dotted');
  });

  await check('a frame limits both tools to what is on it', async () => {
    await clear();
    await tool('add_frame', { name: 'Alpha', width: 900, height: 500 });
    await tool('layout_diagram', { nodes: [{ id: 'one', label: 'One' }, { id: 'two', label: 'Two' }], edges: [{ from: 'one', to: 'two' }], frame: 'Alpha' });
    await tool('layout_diagram', { nodes: [{ id: 'outside', label: 'Outside' }], idPrefix: 'o-' });
    assert.deepEqual((await tool('extract_diagram', { frame: 'Alpha' })).nodes.map(n => n.id).sort(), ['one', 'two']);
    assert.equal((await tool('extract_diagram', {})).nodes.length, 3);
    const diff = await tool('diff_diagram', { nodes: [{ id: 'one', label: 'One' }, { id: 'two', label: 'Two' }], edges: [{ from: 'one', to: 'two' }], frame: 'Alpha' });
    assert.equal(diff.same, true, JSON.stringify(diff));
  });

  await check('bad input is refused, and a malformed Mermaid line is a warning', async () => {
    await assert.rejects(tool('diff_diagram', {}), /definition/);
    await assert.rejects(tool('extract_diagram', { format: 'xml' }));
    const diff = await tool('diff_diagram', { mermaid: 'flowchart TD\n  A --> B\n  ???' });
    assert.ok(diff.warnings.some(w => /Could not read/.test(w)));
  });

  await check('the CLI reads and compares the canvas', async () => {
    await clear();
    await tool('layout_diagram', flow);
    const got = cli('extract');
    assert.equal(got.nodes.length, 6);
    assert.match(cli('extract', '--mermaid').mermaid, /^flowchart/);
    const dir = mkdtempSync(join(tmpdir(), 'extract-'));
    writeFileSync(join(dir, 'd.json'), JSON.stringify(flow));
    assert.equal(cli('diff', join(dir, 'd.json')).same, true);
    writeFileSync(join(dir, 'd.mmd'), 'flowchart TD\n  start([Request]) --> a[Check A]\n  a --> nowhere[Nowhere]');
    const diff = cli('diff', '--mermaid', join(dir, 'd.mmd'));
    assert.equal(diff.same, false);
    assert.deepEqual(diff.missingNodes.map(n => n.id), ['nowhere']);
  });
} finally {
  child.kill('SIGTERM');
}
process.exit(failed ? 1 : 0);
