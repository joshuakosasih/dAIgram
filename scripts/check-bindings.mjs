#!/usr/bin/env node
// An arrow's binding and the shape's boundElements must agree: what the check reports, and what an update repairs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLayout } from '../dist/core/layout-check.js';
import { bindingProblems, reconcileBindings } from '../dist/core/binding-integrity.js';
import { freePort } from './lib/free-port.mjs';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

const box = (id, x, y, extra = {}) => ({ id, type: 'rectangle', x, y, width: 120, height: 60, ...extra });
const bind = id => ({ elementId: id, focus: 0, gap: 4, fixedPoint: null });
const arrow = (id, from, to, extra = {}) => ({ id, type: 'arrow', x: 120, y: 30, width: 160, height: 0, points: [[0, 0], [160, 0]], startBinding: bind(from), endBinding: bind(to), ...extra });
const kinds = elements => bindingProblems(elements).map(p => p.kind).sort();

await check('a join both records agree on has no problem, and the layout check does not mention it', () => {
  const scene = [box('a', 0, 0, { boundElements: [{ id: 'r', type: 'arrow' }] }), box('b', 280, 0, { boundElements: [{ id: 'r', type: 'arrow' }] }), arrow('r', 'a', 'b')];
  assert.deepEqual(bindingProblems(scene), []);
  assert.equal(checkLayout(scene).issues.filter(i => i.kind === 'broken-binding').length, 0);
});

await check('a shape that does not list its arrow, one that lists an arrow bound elsewhere, and a binding to nothing are each reported', () => {
  const scene = [box('a', 0, 0), box('b', 280, 0, { boundElements: [{ id: 'gone', type: 'arrow' }, { id: 'text', type: 'text' }] }), box('c', 560, 0, { boundElements: [{ id: 'r', type: 'arrow' }] }), arrow('r', 'a', 'missing')];
  assert.deepEqual(kinds(scene), ['missing-back-reference', 'stale-back-reference', 'stale-back-reference', 'stale-binding']);
  const report = checkLayout(scene);
  assert.equal(report.issues.filter(i => i.kind === 'broken-binding').length, 4);
  assert.match(report.issues.find(i => i.kind === 'broken-binding').message, /update_element/);
});

await check('reconcile makes the records agree: a shape lists exactly the arrows bound to it, a binding to nothing is cleared, text entries stay', () => {
  const scene = new Map([box('a', 0, 0), box('b', 280, 0, { boundElements: [{ id: 'gone', type: 'arrow' }, { id: 'text', type: 'text' }] }), arrow('r', 'a', 'missing')].map(e => [e.id, e]));
  const changed = reconcileBindings(scene);
  assert.deepEqual(bindingProblems([...scene.values()]), []);
  assert.deepEqual(scene.get('b').boundElements, [{ id: 'text', type: 'text' }]);
  assert.deepEqual(scene.get('a').boundElements, [{ id: 'r', type: 'arrow' }]);
  assert.equal(scene.get('r').endBinding, null);
  assert.equal(changed.length, 3);
});

await check('a scope leaves everything else alone', () => {
  const scene = new Map([box('a', 0, 0), box('b', 280, 0), arrow('r', 'a', 'b')].map(e => [e.id, e]));
  reconcileBindings(scene, new Set(['a']));
  assert.deepEqual(scene.get('a').boundElements, [{ id: 'r', type: 'arrow' }]);
  assert.equal(scene.get('b').boundElements, undefined);
});

await check('an arrow ending on the slanted side of a diamond or the curve of an ellipse is not called buried', () => {
  const round = type => [{ id: 'd', type, x: 300, y: 0, width: 160, height: 80 }, box('a', 0, 0),
    // Ends halfway down the upper-left side of the diamond, which is inside its box.
    { id: 'r', type: 'arrow', x: 120, y: 30, width: 220, height: 0, points: [[0, 0], [220, 0]], startBinding: bind('a'), endBinding: bind('d') }];
  for (const type of ['diamond', 'ellipse']) assert.equal(checkLayout(round(type)).issues.filter(i => i.kind === 'buried-arrow-end').length, 0, type);
});

await check('an end inside the shape it is joined to is reported, one at its edge is not', () => {
  const [a, b] = [box('a', 0, 0), box('b', 280, 0)];
  const edge = arrow('r', 'a', 'b', { x: 120, y: 30, points: [[0, 0], [160, 0]] });
  const middle = arrow('m', 'a', 'b', { x: 60, y: 30, points: [[0, 0], [280, 0]] });
  assert.equal(checkLayout([a, b, edge]).issues.filter(i => i.kind === 'buried-arrow-end').length, 0);
  const hit = checkLayout([a, b, middle]).issues.filter(i => i.kind === 'buried-arrow-end');
  assert.ok(hit.length >= 1);
  assert.match(hit[0].message, /route_arrows/);
});

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const child = spawn('node', [join(root, 'dist', 'server.js')], { env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), EXPRESS_SERVER_URL: base, LOG_LEVEL: 'error' }, stdio: 'ignore' });
try {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
    await new Promise(r => setTimeout(r, 100));
  }
  const send = (method, path, body) => fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
  const scene = async () => (await send('GET', '/api/elements')).body.elements;

  await check('moving an arrow to another shape updates both shapes\' boundElements in the same call, and the check is clean', async () => {
    await send('POST', '/api/elements/batch', { elements: [box('a', 0, 0), box('b', 280, 0), box('c', 280, 200), arrow('r', 'a', 'b')] });
    // The browser saves bindings and the shapes' lists together; start from that state.
    await send('PUT', '/api/elements/a', { boundElements: [{ id: 'r', type: 'arrow' }] });
    await send('PUT', '/api/elements/b', { boundElements: [{ id: 'r', type: 'arrow' }] });
    assert.deepEqual(bindingProblems(await scene()), []);
    const moved = await send('PUT', '/api/elements/r', { endBinding: bind('c') });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    const after = await scene();
    const listsOf = id => (after.find(e => e.id === id).boundElements ?? []).map(b => b.id);
    assert.deepEqual([listsOf('a'), listsOf('b'), listsOf('c')], [['r'], [], ['r']]);
    assert.deepEqual(bindingProblems(after), []);
  });

  await check('start and end given as ids rebind the arrow too', async () => {
    const moved = await send('PUT', '/api/elements/r', { end: { id: 'b' } });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    const after = await scene();
    assert.equal(after.find(e => e.id === 'r').endBinding.elementId, 'b');
    assert.deepEqual(bindingProblems(after), []);
    assert.deepEqual((after.find(e => e.id === 'c').boundElements ?? []), []);
  });

  await check('turning an arrow elbowed or plain lays it edge to edge again and keeps its bindings', async () => {
    await send('PUT', '/api/elements/r', { x: 60, y: 30, width: 280, points: [[0, 0], [280, 0]], end: { id: 'b' } });
    for (const elbowed of [false, true, false]) {
      const done = await send('PUT', '/api/elements/r', { elbowed });
      assert.equal(done.status, 200, JSON.stringify(done.body));
      const after = await scene();
      const r = after.find(e => e.id === 'r');
      assert.deepEqual([r.startBinding.elementId, r.endBinding.elementId], ['a', 'b'], `elbowed ${elbowed}`);
      assert.equal(checkLayout(after).issues.filter(i => ['buried-arrow-end', 'detached-arrow', 'broken-binding'].includes(i.kind)).length, 0, `elbowed ${elbowed}`);
    }
  });
} finally {
  child.kill('SIGTERM');
}
process.exit(failed ? 1 : 0);
