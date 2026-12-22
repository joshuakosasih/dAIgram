#!/usr/bin/env node
// Comparing two diagrams: what was added, removed and changed, and the two marked scenes.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareDiagrams } from '../dist/core/diagram-compare.js';
import { freePort } from './lib/free-port.mjs';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

const table = (id, label, rows) => ({ id, label, kind: 'table', rows: rows.map(([name, value]) => ({ name, value })) });
const v1 = { nodes: [table('users', 'users', [['id', 'uuid'], ['email', 'text']]), table('orders', 'orders', [['id', 'uuid'], ['total', 'int'], ['note', 'text']]), { id: 'mail', label: 'Mailer' }], edges: [{ from: 'orders', to: 'users' }, { from: 'users', to: 'mail', label: 'sends' }] };
const v2 = { nodes: [table('users', 'users', [['id', 'uuid'], ['email', 'text']]), table('orders', 'orders', [['id', 'uuid'], ['total', 'numeric'], ['currency', 'text']]), { id: 'pay', label: 'Payments' }], edges: [{ from: 'orders', to: 'users' }, { from: 'pay', to: 'orders' }] };

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', EXPRESS_SERVER_URL: base, DAIGRAM_TUTORIAL: 'off' };
const child = spawn('node', [join(root, 'dist', 'server.js')], { env, stdio: 'ignore' });
const dir = mkdtempSync(join(tmpdir(), 'compare-'));
const cli = args => {
  const run = spawnSync('node', [join(root, 'dist', 'bin.js'), ...args], { env: { ...env, DAIGRAM_NO_AUTOSTART: '1' }, cwd: dir, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
};
const draw = (name, definition) => {
  writeFileSync(join(dir, name), JSON.stringify(definition));
  cli(['layout', name]);
};
const scene = async () => (await (await fetch(`${base}/api/elements`)).json()).elements;
try {
  const deadline = Date.now() + 20000;
  for (;;) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('the server did not start');
    await new Promise(r => setTimeout(r, 100));
  }
  draw('v1.json', v1);
  const before = await scene();
  cli(['snapshot', 'save', 'v1']);
  await fetch(`${base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: [] }) });
  draw('v2.json', v2);
  const after = await scene();

  await check('the same diagram has nothing to report, and nothing in it is coloured', () => {
    const { comparison, scenes } = compareDiagrams(before, before);
    assert.equal(comparison.same, true);
    assert.ok(scenes.after.every(e => e.opacity === 35));
  });

  await check('added, removed and changed are named, rows included', () => {
    const { comparison } = compareDiagrams(before, after);
    assert.deepEqual(comparison.added, { nodes: ['Payments'], edges: ['Payments → orders'] });
    assert.deepEqual(comparison.removed, { nodes: ['Mailer'], edges: ['users → Mailer'] });
    assert.deepEqual(comparison.changed, [{ name: 'orders', what: 'rows', before: 'total int\nnote text', after: 'total numeric\ncurrency text' }]);
  });

  await check('each row of a changed table has its own colour, and what stayed is faded', () => {
    const { scenes } = compareDiagrams(before, after);
    const stroke = (elements, id) => elements.find(e => e.id === id);
    assert.equal(stroke(scenes.after, 'orders:row-1').opacity, 100);
    assert.equal(stroke(scenes.after, 'orders:row-2').strokeColor, '#e8590c', 'retyped');
    assert.equal(stroke(scenes.after, 'orders:row-3').strokeColor, '#2f9e44', 'new');
    assert.equal(stroke(scenes.before, 'orders:row-3').strokeColor, '#e03131', 'gone');
    assert.equal(stroke(scenes.before, 'mail').strokeColor, '#e03131');
    assert.equal(stroke(scenes.after, 'users:row-1').opacity, 35);
  });

  await check('the CLI compares a snapshot or a file with the canvas and writes both pictures', () => {
    const out = cli(['compare', 'v1', '--out', 'diff']);
    assert.equal(out.same, false);
    assert.deepEqual(out.pictures, ['diff-before.png', 'diff-after.png']);
    assert.ok(out.pictures.every(file => existsSync(join(dir, file))));
    writeFileSync(join(dir, 'old.excalidraw'), JSON.stringify({ type: 'excalidraw', elements: before }));
    assert.deepEqual(cli(['compare', 'old.excalidraw']).added.nodes, ['Payments']);
    assert.equal(cli(['compare', 'v1', '--to', 'v1']).same, true);
  });
} finally {
  child.kill();
}
process.exit(failed ? 1 : 0);
