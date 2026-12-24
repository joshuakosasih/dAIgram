#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort } from './lib/free-port.mjs';
import { revisionOf } from '../dist/core/scene-merge.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
const serverPath = join(repoRoot, 'dist', 'server.js');
const port = Number(process.env.PORT || await freePort());
const baseUrl = `http://127.0.0.1:${port}`;

process.env.EXPRESS_SERVER_URL = baseUrl;
process.env.ENABLE_CANVAS_SYNC = 'true';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function request(path, init) {
  const response = await fetch(`${baseUrl}${path}`, init);
  const body = await response.json();
  return { status: response.status, body };
}

function json(value) {
  return {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(value),
  };
}

async function waitForHealth(child, getOutput) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Canvas server exited before health check.\n${getOutput()}`);
    }
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch { /* still starting */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/health`);
}

function waitForExit(child, timeoutMs) {
  return new Promise(resolve => {
    const timeout = setTimeout(() => resolve(false), timeoutMs);
    child.once('exit', () => {
      clearTimeout(timeout);
      resolve(true);
    });
  });
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  if (!await waitForExit(child, 1000)) child.kill('SIGKILL');
}

async function checkRestTextIsTheLabel() {
  await request('/api/elements/clear', { method: 'DELETE' });
  const box = { type: 'rectangle', x: 0, y: 0, width: 200, height: 80 };
  const one = await request('/api/elements', { method: 'POST', ...json({ ...box, id: 'one', text: 'One' }) });
  assert(one.body.element.label?.text === 'One' && !one.body.element.text, 'text on a created shape is not its label');
  const batch = await request('/api/elements/batch', { method: 'POST', ...json({ elements: [
    { ...box, id: 'two', y: 200, text: 'ignored', label: { text: 'Two', textAlign: 'left' } },
    { id: 'free', type: 'text', x: 300, y: 0, text: 'Free' },
  ] }) });
  const [two, free] = batch.body.elements;
  assert(two.label.text === 'Two' && two.label.textAlign === 'left' && !two.text, 'a label given did not win over text');
  assert(free.text === 'Free' && !free.label, 'a text element lost its text');
  const renamed = await request('/api/elements/two', { method: 'PUT', ...json({ text: 'Renamed' }) });
  assert(renamed.body.element.label.text === 'Renamed' && renamed.body.element.label.textAlign === 'left' && !renamed.body.element.text, 'updating a shape\'s text did not relabel it');
}

async function checkReplaceImportIsAtomic(importScene) {
  await request('/api/elements/clear', { method: 'DELETE' });
  await request('/api/elements', {
    method: 'POST',
    ...json({ id: 'baseline', type: 'rectangle', x: 10, y: 20 }),
  });

  let rejected = false;
  try {
    await importScene({
      data: JSON.stringify({
        elements: [{ id: 'bad', type: 'not-a-real-type', x: 0, y: 0 }],
      }),
      mode: 'replace',
    });
  } catch {
    rejected = true;
  }
  assert(rejected, 'replace import should reject an invalid scene');

  const afterInvalidImport = await request('/api/elements');
  assert(
    afterInvalidImport.body.elements?.some(element => element.id === 'baseline'),
    'failed replace import deleted the existing scene',
  );

  await importScene({
    data: JSON.stringify({
      elements: [{ id: 'replacement', type: 'ellipse', x: 30, y: 40 }],
    }),
    mode: 'replace',
  });
  const afterValidImport = await request('/api/elements');
  assert(afterValidImport.body.count === 1, 'successful replace import did not replace the scene');
  assert(afterValidImport.body.elements[0]?.id === 'replacement', 'replace import kept stale elements');
}

async function checkSyncValidatesBeforeUse() {
  for (const payload of [{}, { elements: null }]) {
    const result = await request('/api/elements/sync', {
      method: 'POST',
      ...json(payload),
    });
    assert(result.status === 400, `invalid sync returned HTTP ${result.status} instead of 400`);
    assert(
      result.body.error === 'Expected elements to be an array',
      `invalid sync returned an unexpected error: ${JSON.stringify(result.body.error)}`,
    );
  }
}

async function checkClearKeepsSafetyCopies() {
  const autoCopies = async () => (await request('/api/snapshots')).body.snapshots.filter(s => s.name.startsWith('auto-'));
  await request('/api/elements/clear', { method: 'DELETE' });
  const before = (await autoCopies()).length;
  await request('/api/elements/clear', { method: 'DELETE' });
  assert((await autoCopies()).length === before, 'clearing an empty canvas should not keep a copy');
  for (let round = 1; round <= 5; round++) {
    await request('/api/elements', { method: 'POST', ...json({ id: `keep-${round}`, type: 'rectangle', x: 0, y: 0 }) });
    await request('/api/elements/clear', { method: 'DELETE' });
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  const copies = await autoCopies();
  assert(copies.length === 3, `expected the last 3 safety copies, found ${copies.length}`);
  const newest = copies.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const saved = await request(`/api/snapshots/${encodeURIComponent(newest.name)}`);
  assert(saved.body.snapshot.elements[0]?.id === 'keep-5', 'the safety copy should hold the scene that was cleared');
  await request('/api/elements', { method: 'POST', ...json({ id: 'kept', type: 'rectangle', x: 0, y: 0 }) });
  await request('/api/elements/batch', { method: 'POST', ...json({ replace: true, elements: [{ id: 'new', type: 'ellipse', x: 1, y: 1 }] }) });
  const reserved = await request('/api/snapshots', { method: 'POST', ...json({ name: 'auto-mine' }) });
  assert(reserved.status === 400, 'a snapshot named auto-… would be pruned with the safety copies, so the prefix is reserved');
  await request('/api/elements/sync', { method: 'POST', ...json({ elements: [{ id: 'gone', type: 'rectangle', x: 0, y: 0 }] }) });
  const emptySync = await request('/api/elements/sync', { method: 'POST', ...json({ elements: [] }) });
  assert(emptySync.status === 200, 'syncing an empty scene failed');
  const copiedNames = (await request('/api/snapshots')).body.snapshots.filter(s => s.name.startsWith('auto-'));
  const lastCopy = (await request(`/api/snapshots/${encodeURIComponent(copiedNames.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0].name)}`)).body.snapshot;
  assert(lastCopy.elements.some(e => e.id === 'gone'), 'a sync that empties the canvas should keep a copy of what it discarded');
  const afterReplace = await request('/api/snapshots');
  assert(afterReplace.body.snapshots.some(s => s.name.startsWith('auto-') && s.elementCount === 1), 'a replace should keep a copy of the old scene');
}

// What an editor page sends: only its own changes, each with the revision it was made on.
async function checkSyncMergesChanges() {
  const post = changes => request('/api/elements/sync', { method: 'POST', ...json({ changes: { upserts: [], deletes: [], ...changes } }) });
  const scene = async () => new Map((await request('/api/elements')).body.elements.map(e => [e.id, e]));
  const box = (id, extra = {}) => ({ id, type: 'rectangle', x: 0, y: 0, width: 10, height: 10, version: 5, versionNonce: 5, ...extra });
  await request('/api/elements/clear', { method: 'DELETE' });

  await post({ upserts: [{ element: box('a') }, { element: box('b') }] });
  const first = revisionOf((await scene()).get('a'));
  assert(revisionOf(Object.fromEntries(Object.entries((await scene()).get('a')).reverse())) === first, 'a revision must not depend on key order, which durable storage changes');
  assert((await scene()).size === 2, 'changes must leave other elements alone');

  // Made on what is stored: taken, even with a lower number, and numbered past it.
  await post({ upserts: [{ element: box('a', { x: 1, version: 2 }), base: first }] });
  assert((await scene()).get('a').x === 1 && (await scene()).get('a').version === 6, 'a change to the stored revision must be taken');
  // Made on an older one: the higher version wins.
  await post({ upserts: [{ element: box('a', { x: 2, version: 4 }), base: first }] });
  assert((await scene()).get('a').x === 1, 'an older version must not overwrite a newer one');
  await post({ upserts: [{ element: box('a', { x: 3, version: 9 }), base: first }] });
  assert((await scene()).get('a').x === 3, 'the higher version must win');
  await post({ upserts: [{ element: box('a', { x: 4, version: 99 }), base: first, normalize: true }] });
  assert((await scene()).get('a').x === 3, 'a rewrite nobody asked for must not win');

  await post({ deletes: [{ id: 'a', base: first }] });
  assert((await scene()).has('a'), 'a deletion of an element edited meanwhile must not be taken');
  await post({ deletes: [{ id: 'a', base: revisionOf((await scene()).get('a')) }] });
  assert(!(await scene()).has('a'), 'a deletion of the stored revision must be taken');

  await post({ upserts: [{ element: box('f', { type: 'frame' }) }, { element: box('in', { frameId: 'f' }) }, { element: box('t', { type: 'text', containerId: 'b', text: 'B' }) }] });
  const before = await scene();
  await post({ upserts: [{ element: box('b', { x: 7, version: 6 }), base: revisionOf(before.get('b')) }] });
  await post({ deletes: ['b', 't', 'f'].map(id => ({ id, base: revisionOf(before.get(id)) })) });
  const after = await scene();
  assert(after.has('b') && after.has('t'), 'a shape that stays must keep its label');
  assert(!after.has('f') && after.get('in').frameId === null, 'nothing may stay on a deleted frame');

  await post({ order: ['t', 'in', 'b'] });
  assert([...(await scene()).keys()].join() === 't,in,b', 'a changed stacking order must be stored');
  const all = await scene();
  await post({ deletes: [...all.values()].map(e => ({ id: e.id, base: revisionOf(e) })) });
  assert((await scene()).size === 0, 'deleting everything must empty the canvas');
  const copies = (await request('/api/snapshots')).body.snapshots.filter(s => s.name.startsWith('auto-')).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  assert(copies[0].elementCount === 3, 'changes that empty the canvas must keep a copy of it');
  assert((await request('/api/elements/sync', { method: 'POST', ...json({ changes: { upserts: [{}], deletes: [] } }) })).status === 400, 'malformed changes must be refused');

  // A page's own rewriting of what an agent wrote does not count as an edit against a deletion.
  await request('/api/elements', { method: 'POST', ...json({ id: 's', type: 'rectangle', x: 0, y: 0 }) });
  const unwritten = revisionOf((await scene()).get('s'));
  await post({ upserts: [{ element: box('s'), base: unwritten, normalize: true }, { element: box('s-label', { type: 'text', containerId: 's', text: 'S' }), normalize: true }] });
  await post({ deletes: [{ id: 's', base: unwritten }] });
  assert((await scene()).size === 0, 'a rewrite must not defeat a deletion, and the label it made goes with its shape');

  await post({ upserts: [{ element: box('c') }] });
  const { epoch } = (await request('/api/elements')).body;
  await request('/api/elements/clear', { method: 'DELETE' });
  assert((await post({ epoch, upserts: [{ element: box('c', { version: 9 }) }] })).status === 409, 'changes made before a clear must be refused');
  assert((await scene()).size === 0, 'refused changes must not be stored');
}

async function checkSnapshotsAreImmutable() {
  await request('/api/elements/clear', { method: 'DELETE' });
  await request('/api/elements/batch', {
    method: 'POST',
    ...json({ elements: [
      { id: 'a', type: 'rectangle', x: 0, y: 0, width: 100, height: 100 },
      { id: 'b', type: 'rectangle', x: 300, y: 0, width: 100, height: 100 },
      { id: 'edge', type: 'arrow', x: 0, y: 0, start: { id: 'a' }, end: { id: 'b' } },
    ] }),
  });
  await request('/api/snapshots', { method: 'POST', ...json({ name: 'before-move' }) });
  const before = await request('/api/snapshots/before-move');

  await request('/api/elements/a', { method: 'PUT', ...json({ x: 100 }) });
  const after = await request('/api/snapshots/before-move');

  assert(
    JSON.stringify(before.body.snapshot) === JSON.stringify(after.body.snapshot),
    'saved snapshot changed after live bound-arrow geometry was updated',
  );
}

function runCli(args) {
  return new Promise(resolve => {
    const cli = spawn(process.execPath, [join(repoRoot, 'dist', 'bin.js'), ...args], {
      cwd: repoRoot,
      env: { ...process.env, EXPRESS_SERVER_URL: baseUrl, DAIGRAM_NO_AUTOSTART: '1', LOG_LEVEL: 'error' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    cli.stdout.on('data', chunk => { out += chunk.toString(); });
    cli.stderr.on('data', chunk => { out += chunk.toString(); });
    cli.on('exit', code => resolve({ code, out }));
  });
}

async function sceneIds() {
  const { body } = await request('/api/elements');
  return body.elements.map(element => element.id).sort();
}

// A browser-synced scene with a native frame, saved as a snapshot, then the
// canvas changed. Restoring must bring the frame and its child back.
async function seedFrameSnapshot(name) {
  await request('/api/elements/clear', { method: 'DELETE' });
  await request('/api/elements/sync', {
    method: 'POST',
    ...json({ elements: [
      { id: 'zone', type: 'frame', x: 0, y: 0, width: 400, height: 300, name: 'Zone' },
      { id: 'inside', type: 'rectangle', x: 20, y: 20, width: 100, height: 50, frameId: 'zone' },
    ] }),
  });
  await request('/api/snapshots', { method: 'POST', ...json({ name }) });
  await request('/api/elements/clear', { method: 'DELETE' });
  await request('/api/elements', { method: 'POST', ...json({ id: 'later', type: 'ellipse', x: 0, y: 0 }) });
}

// A snapshot holding a type the batch schema rejects must leave the canvas as is.
async function seedUnsupportedSnapshot(name) {
  await request('/api/elements/clear', { method: 'DELETE' });
  await request('/api/elements/sync', {
    method: 'POST',
    ...json({ elements: [{ id: 'web', type: 'embeddable', x: 0, y: 0, width: 300, height: 200 }] }),
  });
  await request('/api/snapshots', { method: 'POST', ...json({ name }) });
  await request('/api/elements/clear', { method: 'DELETE' });
  await request('/api/elements', { method: 'POST', ...json({ id: 'keep', type: 'rectangle', x: 0, y: 0 }) });
}

async function checkCliSnapshotRestore() {
  await seedFrameSnapshot('cli-frame');
  const restored = await runCli(['snapshot', 'restore', 'cli-frame']);
  assert(restored.code === 0, `restore of a frame snapshot failed: ${restored.out.trim()}`);
  assert(JSON.stringify(await sceneIds()) === '["inside","zone"]', 'frame snapshot did not restore exactly');
  const { body } = await request('/api/elements/inside');
  assert(body.element?.frameId === 'zone', 'restored child lost its frameId');

  await seedUnsupportedSnapshot('cli-bad');
  const rejected = await runCli(['snapshot', 'restore', 'cli-bad']);
  assert(rejected.code !== 0, 'restore of an unsupported snapshot reported success');
  assert(JSON.stringify(await sceneIds()) === '["keep"]', 'rejected restore changed the canvas');
}

async function checkMcpSnapshotRestore(callTool) {
  await seedFrameSnapshot('mcp-frame');
  const restored = await callTool('restore_snapshot', { name: 'mcp-frame' });
  assert(!restored.isError, `restore of a frame snapshot failed: ${JSON.stringify(restored.content)}`);
  assert(JSON.stringify(await sceneIds()) === '["inside","zone"]', 'frame snapshot did not restore exactly');

  await seedUnsupportedSnapshot('mcp-bad');
  const rejected = await callTool('restore_snapshot', { name: 'mcp-bad' });
  assert(rejected.isError, 'restore of an unsupported snapshot reported success');
  assert(JSON.stringify(await sceneIds()) === '["keep"]', 'rejected restore changed the canvas');
}

async function checkMcpTypedFilters(callTool) {
  await request('/api/elements/clear', { method: 'DELETE' });
  const seeded = await request('/api/elements/batch', {
    method: 'POST',
    ...json({ elements: [
      { id: '123', type: 'rectangle', x: 100, y: 20, width: 80, locked: true, opacity: 0 },
      { id: 'unlocked', type: 'rectangle', x: 200, y: 20, width: 80, locked: false, opacity: 100 },
      { id: 'outside', type: 'rectangle', x: 500, y: 20, width: 80, locked: true, opacity: 0 },
      { id: 'ellipse', type: 'ellipse', x: 100, y: 20, width: 80, locked: true, opacity: 0 },
    ] }),
  });
  assert(seeded.status === 200, `failed to seed query elements: ${JSON.stringify(seeded.body)}`);

  const cases = [
    [{ filter: { locked: true } }, ['123', 'ellipse', 'outside']],
    [{ filter: { locked: false } }, ['unlocked']],
    [{ filter: { x: 100 } }, ['123', 'ellipse']],
    [{ filter: { opacity: 0 } }, ['123', 'ellipse', 'outside']],
    [{ filter: { id: '123' } }, ['123']],
    [{ filter: { id: 123 } }, []],
    [{ filter: { locked: 'true' } }, []],
    [{ filter: { missing: true } }, []],
    [{ type: 'rectangle', bbox: { x_min: 0, x_max: 300 }, filter: { locked: true, width: 80 } }, ['123']],
    [{ type: 'rectangle', bbox: { x_min: 0, x_max: 300 } }, ['123', 'unlocked']],
    [{ filter: {} }, ['123', 'ellipse', 'outside', 'unlocked']],
  ];
  for (const [args, expected] of cases) {
    const result = await callTool('query_elements', args);
    assert(!result.isError, `query failed: ${JSON.stringify(result.content)}`);
    const ids = JSON.parse(result.content[0].text).map(element => element.id).sort();
    assert(JSON.stringify(ids) === JSON.stringify(expected),
      `query ${JSON.stringify(args)} returned ${JSON.stringify(ids)}, expected ${JSON.stringify(expected)}`);
  }
}

const child = spawn(process.execPath, [serverPath], {
  cwd: repoRoot,
  env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', LOG_LEVEL: 'error' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let output = '';
child.stdout.on('data', chunk => { output += chunk.toString(); });
child.stderr.on('data', chunk => { output += chunk.toString(); });

try {
  await waitForHealth(child, () => output.trim());
  const { importScene } = await import('../dist/core/scene-io.js');
  const { callExcalidrawTool } = await import('../dist/core/mcp-dispatch.js');

  const checks = [
    ['REST text on a shape is its label', checkRestTextIsTheLabel],
    ['MCP queries preserve filter value types', () => checkMcpTypedFilters(callExcalidrawTool)],
    ['replace imports are atomic', () => checkReplaceImportIsAtomic(importScene)],
    ['sync input is validated before use', checkSyncValidatesBeforeUse],
    ['clear and replace keep the last 3 safety copies', checkClearKeepsSafetyCopies],
    ['an editor\'s changes are merged element by element', checkSyncMergesChanges],
    ['saved snapshots are immutable', checkSnapshotsAreImmutable],
    ['CLI snapshot restore is atomic and keeps frames', checkCliSnapshotRestore],
    ['MCP snapshot restore is atomic and keeps frames', () => checkMcpSnapshotRestore(callExcalidrawTool)],
  ];

  let failed = 0;
  for (const [name, check] of checks) {
    try {
      await check();
      console.log(`ok - ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`not ok - ${name}`);
      console.error(`  ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (failed > 0) process.exitCode = 1;
} finally {
  await stopChild(child);
}
