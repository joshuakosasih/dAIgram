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
    U->>A
    A->>A: retry
    loop every minute
    Note over A: ignored`);
  assert.deepEqual(read.nodes.map(n => [n.id, n.label, n.kind]), [['C', 'Client', 'participant'], ['U', 'User\nagent', 'participant'], ['A', undefined, 'participant']]);
  assert.deepEqual(read.edges, [{ from: 'C', to: 'A', label: 'POST /orders' }, { from: 'A', to: 'C', label: '201 Created', style: 'dashed' }, { from: 'A', to: 'U', label: 'notify' }, { from: 'U', to: 'A' }]);
  assert.equal(read.warnings.length, 3);
  assert.deepEqual(parseSequence('---\ntitle: x\n---\nsequenceDiagram\n  A->>B: hi').edges, [{ from: 'A', to: 'B', label: 'hi' }]);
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

  await check('every message is a level arrow bound to a port on each lifeline, which is a thin shape, stacked in order, and the layout has no issues', async () => {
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
      const lifeline = all.find(e => e.groupIds?.includes(lane) && e.customData?.intent?.part === 'lifeline');
      assert.equal(lifeline?.type, 'rectangle', `${participant} has a lifeline that is a shape, in its group`);
      assert.ok(lifeline.width <= 12 && lifeline.height > 100, 'a thin tall shape');
      for (const port of all.filter(e => e.groupIds?.includes(lane) && e.customData?.intent?.part === 'port')) {
        assert.ok(port.x >= lifeline.x - 0.5 && port.x + port.width <= lifeline.x + lifeline.width + 0.5 && port.y >= lifeline.y && port.y + port.height <= lifeline.y + lifeline.height, 'a port lies on its lifeline');
      }
    }
  });

  await check('extract_diagram reads participants and the messages in order, and writes them as Mermaid that reads back', async () => {
    const extracted = await tool('extract_diagram', {});
    assert.equal(extracted.type, 'sequence');
    assert.deepEqual(extracted.nodes.map(n => [n.id, n.label, n.kind]), [['client', 'Client', 'participant'], ['api', 'API Gateway', 'participant'], ['db', 'Database', 'participant']]);
    assert.deepEqual(extracted.edges.map(e => [e.from, e.to, e.label, e.style]), [['client', 'api', 'POST /orders', undefined], ['api', 'db', 'insert order', undefined], ['db', 'api', 'ok', 'dashed'], ['api', 'client', '201 Created', 'dashed']]);
    assert.deepEqual(extracted.warnings, []);
    await assert.rejects(() => tool('update_diagram', { add: { nodes: [{ id: 'cache' }] } }), /sequence diagrams/);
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

  await check('create_from_mermaid draws sequence text with the sequence layout, so every message is attached', async () => {
    await clear();
    const result = await tool('create_from_mermaid', { mermaidDiagram: 'sequenceDiagram\n  participant C as Client\n  C->>API: POST /orders\n  API-->>C: 201 Created\n  C->>C: ignored' });
    assert.equal(result.success, true);
    assert.equal(result.warnings.length, 1);
    const arrows = (await scene()).filter(e => e.type === 'arrow');
    assert.equal(arrows.length, 2);
    assert.ok(arrows.every(a => a.startBinding?.elementId && a.endBinding?.elementId));
    const extracted = await tool('extract_diagram', {});
    assert.deepEqual(extracted.nodes.map(n => [n.id, n.label]), [['C', 'Client'], ['API', 'API']]);
    assert.deepEqual(extracted.edges.map(e => [e.from, e.to, e.label, e.style]), [['C', 'API', 'POST /orders', undefined], ['API', 'C', '201 Created', 'dashed']]);
  });

  await check('create_from_mermaid copes with long labels, odd ids, config and diagrams it cannot draw', async () => {
    await clear();
    const long = 'x'.repeat(80);
    const a = `${'p'.repeat(54)}a_`, b = `${'p'.repeat(54)}aé`;
    const result = await tool('create_from_mermaid', { mermaidDiagram: `sequenceDiagram\n  participant ${a}\n  participant ${b}\n  ${a}->>${b}: ${long}`, config: { elbow: true } });
    assert.equal(result.success, true);
    assert.ok(result.warnings.some(w => /config does not apply/.test(w)));
    assert.ok(result.warnings.some(w => /1 label was shortened/.test(w)));
    const extracted = await tool('extract_diagram', {});
    assert.equal(extracted.nodes.length, 2);
    assert.equal(extracted.edges[0].label.length, 60);
    await assert.rejects(() => tool('create_from_mermaid', { mermaidDiagram: 'sequenceDiagram\n' }), /no participants/);
    const many = Array.from({ length: 101 }, (_, i) => `  participant P${i}`).join('\n');
    await assert.rejects(() => tool('create_from_mermaid', { mermaidDiagram: `sequenceDiagram\n${many}` }), /at most 100 participants/);
  });

  await check('a message to an unknown participant or to itself is left out and reported', async () => {
    await clear();
    const result = await tool('layout_diagram', { type: 'sequence', nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ from: 'a', to: 'b', label: 'hi' }, { from: 'a', to: 'zzz' }, { from: 'b', to: 'b' }] });
    assert.equal(result.warnings.length, 2);
    assert.equal((await scene()).filter(e => e.type === 'arrow').length, 1);
  });

  await check('ids made for one participant never clash with another participant\'s, and a message called message-1 is fine', async () => {
    await clear();
    const result = await tool('layout_diagram', { type: 'sequence', nodes: [{ id: 'api' }, { id: 'api-lifeline' }, { id: 'message-1' }], edges: [{ from: 'api', to: 'api-lifeline', label: 'x' }, { from: 'api-lifeline', to: 'message-1' }] });
    assert.equal(result.warnings, undefined);
    const ids = (await scene()).map(e => e.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal((await tool('extract_diagram', {})).edges.length, 2);
  });

  await check('messages are still read when a lane is ungrouped', async () => {
    await clear();
    await tool('layout_diagram', orders);
    const ungrouped = (await scene()).map(e => ({ ...e, groupIds: [] }));
    await fetch(`${base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: ungrouped }) });
    assert.equal((await tool('extract_diagram', {})).edges.length, 4);
  });

  await check('a flowchart beside a sequence diagram stays a flowchart, and update_diagram will not touch a participant', async () => {
    await clear();
    await tool('layout_diagram', orders);
    await tool('layout_diagram', { nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], edges: [{ from: 'a', to: 'b' }], idPrefix: 'f-' });
    const mixed = await tool('extract_diagram', {});
    assert.equal(mixed.type, 'flow');
    assert.ok(mixed.warnings.some(w => /pass a frame/.test(w)));
    assert.equal((await tool('update_diagram', { dryRun: true, change: { nodes: [{ node: 'A', label: 'Alpha' }] } })).dryRun, true);
    await assert.rejects(() => tool('update_diagram', { remove: { nodes: ['client'] } }), /sequence diagrams/);
    await assert.rejects(() => tool('update_diagram', { add: { edges: [{ from: 'api', to: 'A' }] } }), /sequence diagrams/);
  });
  await check('an arrow drawn by hand from one lifeline to another counts as a message, placed among the others by its height', async () => {
    await clear();
    await tool('layout_diagram', orders);
    const all = await scene();
    const [client, api] = ['client', 'api'].map(id => all.find(e => e.id === `${id}:lifeline`));
    const between = all.filter(e => e.type === 'arrow').sort((a, b) => a.y - b.y).slice(0, 2).map(a => a.y);
    const y = (between[0] + between[1]) / 2;
    const created = await fetch(`${base}/api/elements`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      id: 'by-hand', type: 'arrow', x: client.x + client.width, y, width: api.x - client.x - client.width, height: 0, points: [[0, 0], [api.x - client.x - client.width, 0]],
      startBinding: { elementId: client.id, focus: 0, gap: 0 }, endBinding: { elementId: api.id, focus: 0, gap: 0 }, text: 'by hand'
    }) });
    assert.ok(created.ok);
    const extracted = await tool('extract_diagram', {});
    assert.deepEqual(extracted.edges.map(e => e.label), ['POST /orders', 'by hand', 'insert order', 'ok', '201 Created'], 'in order of height');
    assert.deepEqual(extracted.edges[1] && [extracted.edges[1].from, extracted.edges[1].to], ['client', 'api']);
  });

  await check('a sequence drawn into a frame grows it to the drawing, not past it, though replies run leftwards', async () => {
    await clear();
    await tool('add_frame', { name: 'Seq', width: 400, height: 300 });
    await tool('layout_diagram', { ...orders, frame: 'Seq', x: 40, y: 40 });
    const all = await scene();
    const frame = all.find(e => e.type === 'frame');
    const right = Math.max(...all.filter(e => e.type !== 'frame').map(e => e.x + Math.max(0, ...(e.points ?? [[e.width ?? 0, 0]]).map(p => p[0]))));
    assert.ok(frame.x + frame.width >= right, 'everything is inside');
    assert.equal((await tool('check_layout', { frame: 'Seq' })).issues.filter(i => i.kind === 'outside-frame').length, 0, 'and check_layout agrees');
    assert.ok(frame.x + frame.width <= right + 60, `the frame stops near the drawing: ${frame.x + frame.width - right} spare`);
  });
} finally {
  child.kill('SIGTERM');
}
process.exit(failed ? 1 : 0);
