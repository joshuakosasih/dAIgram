#!/usr/bin/env node
// Sequence diagrams: drawn with every message attached to its participants' lifelines, read back in order, and compared with Mermaid.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSequence } from '../dist/core/mermaid-sequence.js';
import { freePort } from './lib/free-port.mjs';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

await check('a Mermaid sequence diagram is read: participants with names, messages in order, dashed replies', () => {
  const read = parseSequence(`sequenceDiagram
    %% a comment
    participant C as Client
    actor U as User<br/>agent
    C->>A: POST /orders
    A-->>C: 201 Created
    A-)U: notify
    loop every minute
    Note over A: ignored`);
  assert.deepEqual(read.nodes.map(n => [n.id, n.label, n.kind]), [['C', 'Client', 'participant'], ['U', 'User\nagent', 'participant'], ['A', undefined, 'participant']]);
  assert.deepEqual(read.edges, [{ from: 'C', to: 'A', label: 'POST /orders' }, { from: 'A', to: 'C', label: '201 Created', style: 'dashed' }, { from: 'A', to: 'U', label: 'notify' }]);
  assert.equal(read.warnings.length, 2);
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
  const found = ['{', '['].map(c => text.indexOf(c)).filter(i => i >= 0);
  if (!found.length) return text;
  return JSON.parse(text.slice(Math.min(...found), Math.max(text.lastIndexOf('}'), text.lastIndexOf(']')) + 1));
};
const scene = async () => (await (await fetch(`${base}/api/elements`)).json()).elements.filter(e => !e.isDeleted);
const clear = () => fetch(`${base}/api/elements/clear`, { method: 'DELETE' });

const orders = {
  type: 'sequence',
  nodes: [{ id: 'client', label: 'Client' }, { id: 'api', label: 'API Gateway', color: 'green' }, { id: 'db', label: 'Database', color: 'cyan' }],
  edges: [{ from: 'client', to: 'api', label: 'POST /orders' }, { from: 'api', to: 'db', label: 'insert order' }, { from: 'db', to: 'api', label: 'ok', style: 'dashed' }, { from: 'api', to: 'client', label: '201 Created', style: 'dashed' }]
};

try {
  const deadline = Date.now() + 20000;
  for (;;) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('the server did not start');
    await new Promise(r => setTimeout(r, 100));
  }

  await check('every message is a level arrow bound to a port on each lifeline, stacked in order, and the layout has no issues', async () => {
    await clear();
    const result = await tool('layout_diagram', orders);
    assert.equal(result.issues, undefined);
    const all = await scene();
    const byId = new Map(all.map(e => [e.id, e]));
    const arrows = all.filter(e => e.type === 'arrow');
    assert.equal(arrows.length, 4);
    for (const arrow of arrows) {
      assert.ok(arrow.points.every(p => p[1] === 0), `${arrow.id} is level`);
      for (const [binding, tip] of [[arrow.startBinding, arrow.x], [arrow.endBinding, arrow.x + arrow.points.at(-1)[0]]]) {
        const port = byId.get(binding.elementId);
        assert.equal(port.customData.intent.part, 'port');
        assert.ok(Math.abs(port.y + port.height / 2 - arrow.y) < 0.5, 'the port is at the arrow\'s height');
        assert.ok(tip >= port.x - 0.5 && tip <= port.x + port.width + 0.5, 'the arrow ends on the port');
        assert.deepEqual(port.boundElements, [{ type: 'arrow', id: arrow.id }]);
      }
    }
    assert.deepEqual(arrows.map(a => a.y), [...arrows.map(a => a.y)].sort((a, b) => a - b));
    for (const participant of ['client', 'api', 'db']) {
      const lane = byId.get(participant).groupIds[0];
      assert.ok(all.filter(e => e.groupIds?.includes(lane)).some(e => e.type === 'line' && e.strokeStyle === 'dashed'), `${participant} has a dashed lifeline in its group`);
    }
  });

  await check('extract_diagram reads participants and the messages in order, and writes them as Mermaid that reads back', async () => {
    const extracted = await tool('extract_diagram', {});
    assert.equal(extracted.type, 'sequence');
    assert.deepEqual(extracted.nodes.map(n => [n.id, n.label, n.kind]), [['client', 'Client', 'participant'], ['api', 'API Gateway', 'participant'], ['db', 'Database', 'participant']]);
    assert.deepEqual(extracted.edges.map(e => [e.from, e.to, e.label, e.style]), [['client', 'api', 'POST /orders', undefined], ['api', 'db', 'insert order', undefined], ['db', 'api', 'ok', 'dashed'], ['api', 'client', '201 Created', 'dashed']]);
    assert.deepEqual(extracted.warnings, []);
    const { mermaid } = await tool('extract_diagram', { format: 'mermaid' });
    assert.match(mermaid, /^sequenceDiagram\n {2}participant client as Client/);
    const read = parseSequence(mermaid);
    assert.deepEqual(read.edges.map(e => [e.from, e.to, e.label, e.style]), [['client', 'api', 'POST /orders', undefined], ['api', 'db', 'insert order', undefined], ['db', 'api', 'ok', 'dashed'], ['api', 'client', '201 Created', 'dashed']]);
  });

  await check('diff_diagram compares the canvas with Mermaid sequence text', async () => {
    const { mermaid } = await tool('extract_diagram', { format: 'mermaid' });
    assert.equal((await tool('diff_diagram', { mermaid })).same, true);
    const changed = await tool('diff_diagram', { mermaid: mermaid.replace('insert order', 'save order') + '\n  client->>db: peek' });
    assert.equal(changed.same, false);
    assert.deepEqual(changed.changedEdges.map(e => [e.from, e.to, e.defined, e.canvas]), [['api', 'db', 'save order', 'insert order']]);
    assert.deepEqual(changed.missingEdges.map(e => [e.from, e.to]), [['client', 'db']]);
  });

  await check('a message to an unknown participant or to itself is left out and reported', async () => {
    await clear();
    const result = await tool('layout_diagram', { type: 'sequence', nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ from: 'a', to: 'b', label: 'hi' }, { from: 'a', to: 'zzz' }, { from: 'b', to: 'b' }] });
    assert.equal(result.warnings.length, 2);
    assert.equal((await scene()).filter(e => e.type === 'arrow').length, 1);
  });

  await check('update_diagram says that a sequence diagram is not changed this way', async () => {
    await clear();
    await tool('layout_diagram', orders);
    await assert.rejects(() => tool('update_diagram', { add: { nodes: [{ id: 'cache' }] } }), /sequence diagrams/);
  });
} finally {
  child.kill('SIGTERM');
}
process.exit(failed ? 1 : 0);
