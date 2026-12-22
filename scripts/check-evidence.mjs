#!/usr/bin/env node
// Evidence on nodes and arrows: the schema, the check against files, drawing it through layout_diagram, and the CLI.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EvidenceSchema, checkEvidence, verifyEvidence } from '../dist/core/evidence.js';
import { freePort } from './lib/free-port.mjs';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

const source = ['function a() {', '  return 1;', '}', '', 'export function pay(order) {', '  return charge(order.total);', '}'].join('\n');
const files = { 'src/pay.ts': source };
const read = file => files[file];
const cited = { grade: 'cited', file: 'src/pay.ts', lines: [5, 7], quote: 'export function pay(order) { return charge(order.total); }' };

await check('the schema asks of each grade what it needs and refuses paths outside the repository', () => {
  assert.ok(EvidenceSchema.safeParse({ grade: 'inferred' }).success);
  assert.ok(EvidenceSchema.safeParse(cited).success);
  assert.ok(EvidenceSchema.safeParse({ grade: 'parsed', file: 'db/001.sql', lines: [3, 9], symbol: 'users', commit: 'a1b2c3d' }).success);
  for (const bad of [{ grade: 'parsed' }, { grade: 'cited', file: 'a.ts', lines: [1, 2] }, { grade: 'cited', file: 'a.ts', quote: 'x' }, { grade: 'cited', file: '/etc/passwd', lines: [1, 1], quote: 'x' },
    { grade: 'cited', file: '../x', lines: [1, 1], quote: 'x' }, { grade: 'parsed', file: '\\server\\share' }, { grade: 'parsed', file: 'a\u0000b' }, { grade: 'cited', file: 'a.ts', lines: [5, 2], quote: 'x' }, { grade: 'guess' }, { grade: 'parsed', file: 'a.ts', commit: 'not-hex' }]) {
    assert.equal(EvidenceSchema.safeParse(bad).success, false, JSON.stringify(bad));
  }
});

await check('a cited quote is looked for in the cited lines, whatever the spacing, and nowhere else', () => {
  assert.equal(verifyEvidence(cited, read), 'ok');
  assert.equal(verifyEvidence({ ...cited, lines: [1, 3] }, read), 'quote-not-found', 'the text is in the file, but not at those lines');
  assert.equal(verifyEvidence({ ...cited, quote: 'return charge(order.amount)' }, read), 'quote-not-found');
  assert.equal(verifyEvidence({ ...cited, lines: [5, 99] }, read), 'lines-out-of-range');
  assert.equal(verifyEvidence({ ...cited, file: 'src/gone.ts' }, read), 'file-missing');
  assert.equal(verifyEvidence({ grade: 'parsed', file: 'src/pay.ts', lines: [5, 6] }, read), 'ok');
  assert.equal(verifyEvidence({ grade: 'parsed', file: 'src/pay.ts', lines: [50, 60] }, read), 'lines-out-of-range');
  assert.equal(verifyEvidence({ grade: 'inferred' }, read), 'unchecked');
  assert.equal(verifyEvidence({ grade: 'parsed', file: 'src/pay.ts', lines: [8, 8] }, file => `${source}\n`), 'lines-out-of-range', 'a final newline does not make another line');
  assert.equal(verifyEvidence({ grade: 'parsed', file: 'e.txt', lines: [1, 1] }, () => ''), 'lines-out-of-range', 'an empty file has no lines');
});

await check('every element that carries evidence is reported, and a stored one that is not valid is named', () => {
  const { reports, invalid } = checkEvidence([
    { id: 'pay', type: 'rectangle', x: 0, y: 0, customData: { evidence: cited } },
    { id: 'pay-label', type: 'text', x: 0, y: 0, text: 'Pay', containerId: 'pay' },
    { id: 'plain', type: 'rectangle', x: 0, y: 0 },
    { id: 'gone', type: 'rectangle', x: 0, y: 0, isDeleted: true, customData: { evidence: cited } },
    { id: 'broken', type: 'rectangle', x: 0, y: 0, customData: { evidence: { grade: 'cited' } } }
  ], read);
  assert.deepEqual(reports.map(r => [r.id, r.label, r.status]), [['pay', 'Pay', 'ok']]);
  assert.deepEqual(invalid, ['broken']);
});

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', EXPRESS_SERVER_URL: base, ENABLE_CANVAS_SYNC: 'true', DAIGRAM_EVIDENCE_URL: 'vscode://file/repo/{file}:{start}' };
const child = spawn('node', [join(root, 'dist', 'server.js')], { env, stdio: 'ignore' });
const tool = async (name, args) => {
  const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  const result = JSON.parse((await res.text()).split('\n').find(l => l.startsWith('data: ')).slice(6)).result;
  if (result.isError) throw new Error(result.content[0].text);
  const text = result.content[0].text;
  return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
};
const scene = async () => (await (await fetch(`${base}/api/elements`)).json()).elements;
const cli = (args, cwd) => spawnSync('node', [join(root, 'dist', 'bin.js'), ...args], { env: { ...env, DAIGRAM_NO_AUTOSTART: '1' }, cwd, encoding: 'utf8' });
try {
  const deadline = Date.now() + 20000;
  for (;;) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('the server did not start');
    await new Promise(r => setTimeout(r, 100));
  }

  await check('layout_diagram keeps evidence on the shape of a node and on an arrow', async () => {
    await tool('layout_diagram', {
      idPrefix: 'e-',
      nodes: [{ id: 'web', label: 'Web', link: 'db', evidence: cited }, { id: 'db', kind: 'database', label: 'Postgres', evidence: { grade: 'parsed', file: 'db/001.sql', lines: [1, 4] } }, { id: 'guess', label: 'Cache', evidence: { grade: 'inferred' } }],
      edges: [{ from: 'web', to: 'db', label: 'orders', evidence: { grade: 'parsed', file: 'db/001.sql', lines: [2, 2] } }, { from: 'web', to: 'guess' }]
    });
    const all = await scene();
    assert.deepEqual(all.find(e => e.id === 'e-web').customData.evidence, cited);
    assert.equal(all.find(e => e.id === 'e-web').customData.intent.id, 'web', 'the intent record is still there');
    assert.equal(all.find(e => e.id === 'e-web').link, '?element=e-db', 'a node with evidence keeps its link: they are separate fields');
    assert.equal(all.find(e => e.id === 'e-guess').customData.evidence.grade, 'inferred');
    assert.equal(all.filter(e => e.type === 'arrow' && e.customData?.evidence).length, 1);
    await assert.rejects(tool('layout_diagram', { nodes: [{ id: 'x', evidence: { grade: 'cited', file: 'a.ts' } }] }), /quote|lines/);
  });

  await check('update_diagram sets evidence on new and changed nodes and arrows, and check_layout counts the inferred ones', async () => {
    await tool('layout_diagram', { idPrefix: 'u-', nodes: [{ id: 'api', label: 'API' }, { id: 'db', label: 'DB' }], edges: [{ from: 'api', to: 'db' }] });
    await tool('update_diagram', {
      add: { nodes: [{ id: 'cache', label: 'Cache', evidence: cited }], edges: [{ from: 'API', to: 'cache', label: 'reads', evidence: { grade: 'inferred' } }] },
      change: { nodes: [{ node: 'API', evidence: cited }], edges: [{ from: 'API', to: 'DB', evidence: { grade: 'inferred' } }] }
    });
    const all = await scene();
    const node = label => all.find(e => e.type === 'rectangle' && e.label?.text === label && (e.id.startsWith('u-') || e.id === 'cache'));
    assert.deepEqual(node('Cache').customData.evidence, cited);
    assert.deepEqual(node('API').customData.evidence, cited);
    assert.equal(node('API').customData.intent.id, 'api', 'the rest of customData stays');
    assert.ok(all.filter(e => e.type === 'arrow' && e.customData?.evidence?.grade === 'inferred').length >= 2);
    assert.ok((await tool('check_layout', {})).unverified >= 2);
  });

  await check('a sequence diagram keeps evidence on participants and messages, and extract_diagram reads it back', async () => {
    await fetch(`${base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: [] }) });
    await tool('layout_diagram', { type: 'sequence', idPrefix: 's-', nodes: [{ id: 'web', evidence: cited }, { id: 'api' }], edges: [{ from: 'web', to: 'api', label: 'pay', evidence: { grade: 'inferred' } }, { from: 'api', to: 'web' }] });
    const read = await tool('extract_diagram', {});
    assert.equal(read.type, 'sequence');
    assert.deepEqual(read.nodes.map(n => n.evidence), [cited, undefined]);
    assert.deepEqual(read.edges.map(e => e.evidence), [{ grade: 'inferred' }, undefined]);
  });

  await check('an update that sets customData keeps the evidence unless it names it', async () => {
    const element = async () => (await scene()).find(e => e.id === 's-web').customData;
    await tool('update_element', { id: 's-web', customData: { intent: { id: 'web', kind: 'participant' }, note: 'x' } });
    assert.deepEqual([(await element()).evidence, (await element()).note], [cited, 'x']);
    await tool('update_element', { id: 's-web', customData: { evidence: { grade: 'inferred' } } });
    assert.deepEqual((await element()).evidence, { grade: 'inferred' });
    await tool('update_element', { id: 's-web', customData: { evidence: null } });
    assert.equal('evidence' in (await element()), false);
  });

  await check('setting only the evidence on a drawn sequence diagram leaves it a sequence diagram', async () => {
    await fetch(`${base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: [] }) });
    await tool('layout_diagram', { type: 'sequence', idPrefix: 'q-', nodes: [{ id: 'web' }, { id: 'api' }], edges: [{ from: 'web', to: 'api', label: 'pay' }, { from: 'api', to: 'web' }] });
    const before = await tool('extract_diagram', {});
    for (const id of [before.nodes[0].element, before.edges[0].element]) await tool('update_element', { id, customData: { evidence: cited } });
    const after = await tool('extract_diagram', {});
    assert.equal(after.type, 'sequence');
    assert.equal(after.edges.length, 2);
    assert.deepEqual([after.nodes[0].evidence, after.edges[0].evidence], [cited, cited]);
  });

  await check('a node added to a group never stretches it over a shape that is not in it', async () => {
    await fetch(`${base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: [] }) });
    await tool('layout_diagram', { idPrefix: 'g-', nodes: [{ id: 'svc' }, { id: 'x' }, { id: 'y' }], groups: [{ id: 'd', label: 'data', nodes: ['x', 'y'] }], edges: [{ from: 'svc', to: 'x' }, { from: 'svc', to: 'y' }] });
    const result = await tool('update_diagram', { add: { nodes: [{ id: 'tokens', group: 'data' }], edges: [{ from: 'svc', to: 'tokens' }] } });
    const [group] = (await tool('extract_diagram', {})).groups;
    assert.ok(!group.nodes.includes('svc'), JSON.stringify(group.nodes));
    assert.ok(group.nodes.includes('tokens') || result.warnings?.some(w => /not in the group/.test(w)), 'it is in the group, or the reply says why not');
  });

  const put = async elements => fetch(`${base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements }) });
  const rect = (id, x, y, width, height, customData) => ({ id, type: 'rectangle', x, y, width, height, customData });
  const node = (id, x, y, width = 120, height = 60) => rect(id, x, y, width, height, { intent: { id, kind: 'box' } });
  const zone = (id, x, y, width, height) => rect(id, x, y, width, height, { intent: { group: id } });
  const members = async () => Object.fromEntries((await tool('extract_diagram', {})).groups.map(g => [g.id, g.nodes]));

  await check('a shape sticking out over a group edge does not stop a node being added to the group', async () => {
    await put([zone('z', 0, 0, 900, 600), node('a', 100, 100), node('edge', 820, 300)]);
    const out = await tool('update_diagram', { add: { nodes: [{ id: 'new', group: 'z' }], edges: [{ from: 'a', to: 'new' }] } });
    assert.ok(!out.warnings, JSON.stringify(out.warnings));
    assert.ok((await members()).z.includes('new'));
  });

  await check('a group around the group does not stretch over a shape either', async () => {
    await put([zone('outer', -150, 0, 550, 300), zone('inner', 24, 50, 350, 226), node('a', 60, 110, 280, 130), node('b', -130, 330)]);
    const out = await tool('update_diagram', { add: { nodes: [{ id: 'n1', group: 'inner' }, { id: 'n2', group: 'inner' }, { id: 'n3', group: 'inner' }] } });
    const got = await members();
    assert.ok(!got.outer.includes('b'), JSON.stringify(got));
    for (const id of ['n1', 'n2', 'n3']) assert.ok(got.inner.includes(id) || out.warnings?.some(w => w.includes(`"${id}"`)), id);
  });

  await check('with no room in a group on a frame, the new node stays on the frame and out of the group', async () => {
    await put([{ id: 'F', type: 'frame', name: 'F', x: 0, y: 0, width: 700, height: 600 },
      ...[zone('z', 200, 200, 200, 150), node('a', 240, 250), node('l', 40, 210, 120, 130), node('r', 420, 150, 120, 300), node('b', 150, 370, 300), node('t', 150, 120, 300)].map(e => ({ ...e, frameId: 'F' }))]);
    const out = await tool('update_diagram', { frame: 'F', add: { nodes: [{ id: 'new', group: 'z' }], edges: [{ from: 'a', to: 'new' }] } });
    const added = (await scene()).find(e => e.id === 'new');
    assert.ok(added.x >= 0 && added.y >= 0, `${added.x},${added.y}`);
    const got = await members();
    assert.deepEqual(['l', 'r', 'b', 't'].filter(id => got.z.includes(id)), []);
    assert.equal(got.z.includes('new'), !out.warnings?.some(w => w.includes('not in the group')), 'the warning says what happened');
  });

  await check('a spot inside the group that would stretch it over a shape is passed over for another inside it', async () => {
    await put([zone('z', 0, 0, 900, 600), ...[24, 174, 324, 474, 624].map((x, i) => node(`m${i}`, x, 44)), node('edge', 850, 400)]);
    const out = await tool('update_diagram', { add: { nodes: [{ id: 'new', group: 'z' }] } });
    assert.ok(!out.warnings, JSON.stringify(out.warnings));
    const got = await members();
    assert.ok(got.z.includes('new') && !got.z.includes('edge'), JSON.stringify(got.z));
  });

  await check('daigram evidence check reads the files from here: ok, a quote that is not there, a file that is not there, and a path that leaves the root', async () => {
    await fetch(`${base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: [] }) });
    const repo = mkdtempSync(join(tmpdir(), 'evidence-'));
    mkdirSync(join(repo, 'src'));
    mkdirSync(join(repo, 'db'));
    writeFileSync(join(repo, 'src', 'pay.ts'), source);
    writeFileSync(join(repo, 'db', '001.sql'), 'create table users (id int);\ncreate table orders (id int, user_id int);\n');
    const outside = mkdtempSync(join(tmpdir(), 'outside-'));
    writeFileSync(join(outside, 'secret.txt'), 'export function pay(order) { return charge(order.total); }');
    symlinkSync(join(outside, 'secret.txt'), join(repo, 'src', 'link.ts'));
    await tool('layout_diagram', {
      idPrefix: 'k-',
      nodes: [
        { id: 'pay', label: 'Pay', evidence: cited },
        { id: 'moved', label: 'Moved', evidence: { ...cited, quote: 'return charge(order.amount)' } },
        { id: 'lost', label: 'Lost', evidence: { ...cited, file: 'src/gone.ts' } },
        { id: 'link', label: 'Link', evidence: { ...cited, file: 'src/link.ts' } },
        { id: 'tbl', label: 'Users', evidence: { grade: 'parsed', file: 'db/001.sql', lines: [1, 1] } },
        { id: 'guess', label: 'Guess', evidence: { grade: 'inferred' } }
      ],
      edges: []
    });
    const run = cli(['evidence', 'check', '--root', repo]);
    assert.equal(run.status, 1, run.stderr);
    const report = JSON.parse(run.stdout);
    assert.equal(report.ok, 2);
    assert.equal(report.unchecked, 1);
    assert.deepEqual(report.problems.map(p => [p.label, p.status]).sort(), [['Link', 'file-missing'], ['Lost', 'file-missing'], ['Moved', 'quote-not-found']]);
    const clean = cli(['evidence', 'check', '--root', repo, '--frame', 'nothing']);
    assert.notEqual(clean.status, 0);
    assert.equal(cli(['evidence']).status, 2, 'it needs the word check');
  });
  await check('GET /api/evidence gives the page the address template of the server', async () => {
    assert.deepEqual(await (await fetch(`${base}/api/evidence`)).json(), { urlTemplate: 'vscode://file/repo/{file}:{start}' });
  });
} finally {
  child.kill('SIGTERM');
}
process.exit(failed ? 1 : 0);
