#!/usr/bin/env node
// extract_diagram on diagrams the Mermaid converter drew: state markers, text inside a shape as its body, special arrowheads.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort } from './lib/free-port.mjs';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const child = spawn('node', [join(root, 'dist', 'server.js')], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', EXPRESS_SERVER_URL: base, ENABLE_CANVAS_SYNC: 'true' }, stdio: 'ignore' });
const convert = async mermaidDiagram => {
  await fetch(`${base}/api/elements/clear`, { method: 'DELETE' });
  const res = await fetch(`${base}/api/elements/from-mermaid`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mermaidDiagram }) });
  assert.equal(res.status, 200);
  const result = await (await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'extract_diagram', arguments: {} } }) }).then(r => r.text()));
  const text = JSON.parse(result.split('\n').find(l => l.startsWith('data: ')).slice(6)).result.content[0].text;
  return JSON.parse(text.slice(text.indexOf('{')));
};

try {
  const deadline = Date.now() + 20000;
  for (;;) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('the server did not start');
    await new Promise(r => setTimeout(r, 100));
  }

  await check('a state diagram reads as states, with its start and end markers named by id and no warnings', async () => {
    const diagram = await convert('stateDiagram-v2\n  [*] --> Idle\n  Idle --> Running: start\n  Running --> Idle: stop\n  Running --> [*]');
    assert.deepEqual(diagram.nodes.map(n => n.id).filter(id => /^(start|end)$/.test(id)).sort(), ['end', 'start']);
    assert.deepEqual(diagram.nodes.map(n => n.label).sort(), ['', '', 'Idle', 'Running']);
    assert.equal(diagram.edges.length, 4);
    assert.deepEqual(diagram.warnings, []);
  });

  await check('a class diagram reads as classes with their members as the body, and the inheritance head on the parent', async () => {
    const diagram = await convert('classDiagram\n  class Animal {\n    +String name\n    +eat()\n  }\n  class Dog {\n    +bark()\n  }\n  Animal <|-- Dog');
    const node = label => diagram.nodes.find(n => n.label === label);
    assert.deepEqual(node('Animal').body, ['+String name', '+eat()']);
    assert.deepEqual(node('Dog').body, ['+bark()']);
    assert.equal(diagram.edges.length, 1);
    assert.deepEqual([diagram.edges[0].from, diagram.edges[0].to], [node('Dog').id, node('Animal').id]);
    assert.deepEqual(diagram.edges[0].heads, { to: 'triangle_outline' });
    assert.deepEqual(diagram.notes, []);
  });

  await check('an ER diagram reads as entities with a row per attribute, and the cardinality on each end', async () => {
    const diagram = await convert('erDiagram\n  USER ||--o{ ORDER : places\n  USER {\n    uuid id PK\n    string email\n  }\n  ORDER {\n    uuid id PK\n    uuid user_id FK\n  }');
    const node = label => diagram.nodes.find(n => n.label === label);
    assert.deepEqual(node('USER').body, ['uuid id PK', 'string email']);
    assert.deepEqual(node('ORDER').body, ['uuid id PK', 'uuid user_id FK']);
    assert.equal(diagram.edges[0].label, 'places');
    assert.deepEqual(diagram.edges[0].heads, { from: 'cardinality_exactly_one', to: 'cardinality_zero_or_many' });
  });
  await check('update_diagram renames and adds on a converted diagram, and removing a class takes its dividers and members with it', async () => {
    const mcp = async (name, args) => {
      const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
      const result = JSON.parse((await res.text()).split('\n').find(l => l.startsWith('data: ')).slice(6)).result;
      assert.ok(!result.isError, result.content[0].text);
    };
    const scene = async () => (await (await fetch(`${base}/api/elements`)).json()).elements.filter(e => !e.isDeleted);
    await convert('stateDiagram-v2\n  [*] --> Idle\n  Idle --> Running: start');
    await mcp('update_diagram', { change: { nodes: [{ node: 'Idle', label: 'Waiting' }] }, add: { nodes: [{ id: 'failed', label: 'Failed' }], edges: [{ from: 'Running', to: 'failed', label: 'error' }] } });
    await convert('classDiagram\n  class Animal {\n    +eat()\n  }\n  class Dog {\n    +bark()\n  }\n  Animal <|-- Dog');
    const before = (await scene()).length;
    await mcp('update_diagram', { remove: { nodes: ['Dog'] } });
    const after = await scene();
    assert.ok(!after.some(e => e.text === '+bark()'), 'the member text is gone');
    assert.ok(after.length < before - 3, `Dog's box, text, dividers and arrow are gone (${before} -> ${after.length})`);
    assert.ok(after.some(e => e.text === '+eat()'), 'Animal is untouched');
  });
  await check('renaming a box that is named by free text changes that text and leaves no old text behind', async () => {
    await fetch(`${base}/api/elements/clear`, { method: 'DELETE' });
    const batch = await fetch(`${base}/api/elements/batch`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ elements: [{ id: 'r', type: 'rectangle', x: 0, y: 0, width: 200, height: 100 }, { id: 't', type: 'text', x: 20, y: 30, width: 60, height: 20, text: 'Login' }] }) });
    assert.ok(batch.ok);
    const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_diagram', arguments: { change: { nodes: [{ node: 'Login', label: 'Sign in' }] } } } }) });
    const result = JSON.parse((await res.text()).split('\n').find(l => l.startsWith('data: ')).slice(6)).result;
    assert.ok(!result.isError, result.content[0].text);
    const after = (await (await fetch(`${base}/api/elements`)).json()).elements.filter(e => !e.isDeleted);
    assert.deepEqual(after.filter(e => e.type === 'text').map(e => e.text), ['Sign in']);
    assert.equal(after.length, 2);
  });
} finally {
  child.kill('SIGTERM');
}
process.exit(failed ? 1 : 0);
