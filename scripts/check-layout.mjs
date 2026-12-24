#!/usr/bin/env node
// The layout check: what it reports on small scenes, then through the MCP tool and the CLI against a server.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLayout, fittedSize } from '../dist/core/layout-check.js';
import { freePort } from './lib/free-port.mjs';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

const box = (id, x, y, w = 160, h = 80, extra = {}) => ({ id, type: 'rectangle', x, y, width: w, height: h, ...extra });
const kinds = report => report.issues.map(i => i.kind);

await check('a tidy scene has no issues', () => {
  const report = checkLayout([box('a', 0, 0, 160, 80, { text: 'Web app' }), box('b', 300, 0, 160, 80, { text: 'API' }),
    { id: 'ar', type: 'arrow', x: 168, y: 40, width: 124, height: 0, points: [[0, 0], [124, 0]], start: { id: 'a' }, end: { id: 'b' } }]);
  assert.deepEqual(report.issues, []);
  assert.equal(report.ok, true);
});

await check('an arrow through another arrow\'s label is reported, one beside it is not', () => {
  const labelled = { id: 'l', type: 'arrow', x: 0, y: 0, width: 400, height: 0, points: [[0, 0], [400, 0]], label: { text: 'persist', fontSize: 14 } };
  const through = { id: 't', type: 'arrow', x: 200, y: -80, width: 0, height: 160, points: [[0, 0], [0, 160]] };
  const beside = { id: 'b', type: 'arrow', x: 20, y: -80, width: 0, height: 160, points: [[0, 0], [0, 160]] };
  const hit = checkLayout([labelled, through]).issues.filter(i => i.kind === 'label-crossed');
  assert.equal(hit.length, 1);
  assert.deepEqual(hit[0].ids, ['t', 'l']);
  assert.equal(checkLayout([labelled, beside]).issues.filter(i => i.kind === 'label-crossed').length, 0);
});

await check('a label that is its own text element is checked where that text is, not where the middle of the arrow would put it', () => {
  const arrow = { id: 'l', type: 'arrow', x: 0, y: 0, width: 400, height: 0, points: [[0, 0], [400, 0]] };
  const text = { id: 'lt', type: 'text', text: 'persist', containerId: 'l', x: 40, y: -9, width: 60, height: 18 };
  const atText = { id: 'a', type: 'arrow', x: 70, y: -80, width: 0, height: 160, points: [[0, 0], [0, 160]] };
  const atMiddle = { id: 'm', type: 'arrow', x: 200, y: -80, width: 0, height: 160, points: [[0, 0], [0, 160]] };
  assert.deepEqual(checkLayout([arrow, text, atText]).issues.filter(i => i.kind === 'label-crossed').map(i => i.ids), [['a', 'l']]);
  assert.equal(checkLayout([arrow, text, atMiddle]).issues.filter(i => i.kind === 'label-crossed').length, 0);
});

await check('an unsaved label is checked where the editor puts it: on the corner of an arrow with one bend', () => {
  const labelled = { id: 'l', type: 'arrow', x: 0, y: 0, width: 300, height: 100, points: [[0, 0], [300, 0], [300, 100]], label: { text: 'persist', fontSize: 14 } };
  const at = (id, x) => ({ id, type: 'arrow', x, y: -40, width: 0, height: 80, points: [[0, 0], [0, 80]] });
  // Halfway along the path is x 200; the corner is x 300.
  assert.deepEqual(checkLayout([labelled, at('corner', 290), at('halfway', 200)]).issues.filter(i => i.kind === 'label-crossed').map(i => i.ids), [['corner', 'l']]);
});

await check('a label the browser measured fits a box the editor grew for it', () => {
  const shape = box('a', 0, 0, 220, 110);
  const text = { id: 't', type: 'text', containerId: 'a', x: 5, y: 5, width: 209, height: 100, fontSize: 16, text: 'The billing service retries\nfailed card payments up to\nthree times before it gives\nup and tells the account\nowner' };
  assert.deepEqual(checkLayout([shape, text]).issues, []);
});

await check('a diamond grows in width as well as height for a long label', () => {
  const diamond = box('d', 0, 0, 150, 100, { type: 'diamond', label: { text: 'Has the customer confirmed the delivery address and payment?' }, fontSize: 16 });
  const size = fittedSize(diamond);
  assert.ok(size.width > size.height * 1.5 && size.width < size.height * 3, JSON.stringify(size));
  assert.deepEqual(checkLayout([{ ...diamond, ...size }]).issues, []);
});

await check('each paragraph of a diamond label is wrapped, and a measured label still fits what it grows to', () => {
  const label = { text: 'Valid order?\nCheck the payment status and the delivery address', fontSize: 20 };
  const diamond = box('d', 0, 0, 200, 100, { type: 'diamond', label, fontSize: 20 });
  const size = fittedSize(diamond);
  assert.ok(size.width < size.height * 3, JSON.stringify(size));
  const measured = { id: 't', type: 'text', containerId: 'd', fontSize: 20, text: 'WWWWW WWWWW', x: 0, y: 0, width: 190, height: 25 };
  const wide = box('d', 0, 0, 300, 150, { type: 'diamond' });
  assert.deepEqual(checkLayout([{ ...wide, ...fittedSize(wide, measured) }, measured]).issues, []);
});

await check('a long arrow label is wrapped as the editor wraps it before it is weighed', () => {
  const labelled = { id: 'l', type: 'arrow', x: 0, y: 0, width: 0, height: 300, points: [[0, 0], [0, 300]], label: { text: 'retries the payment up to three times', fontSize: 14 } };
  const beside = { id: 'b', type: 'arrow', x: 120, y: 0, width: 0, height: 300, points: [[0, 0], [0, 300]] };
  assert.deepEqual(checkLayout([labelled, beside]).issues.filter(i => i.kind === 'label-crossed'), []);
});

await check('a label that does not fit is reported, with what the box needs', () => {
  const report = checkLayout([box('a', 0, 0, 100, 40, { text: 'Customer subscription renewal service', fontSize: 20 })]);
  assert.deepEqual(kinds(report), ['text-overflow']);
  assert.match(report.issues[0].message, /needs about/);
});

await check('a label given as label: { text } on the shape, as the server stores it, is checked too', () => {
  const report = checkLayout([box('a', 0, 0, 160, 80, { label: { text: 'Customer subscription renewal and invoicing background worker' }, fontSize: 16 })]);
  assert.deepEqual(kinds(report), ['text-overflow']);
});

await check('the text of a diamond or an ellipse has about half or 0.7 of its box, not all of it', () => {
  const long = 'Creation allowed for this trigger?';
  assert.deepEqual(kinds(checkLayout([box('d', 0, 0, 209, 100, { type: 'diamond', label: { text: long }, fontSize: 16 })])), ['text-overflow']);
  assert.deepEqual(kinds(checkLayout([box('e', 0, 0, 200, 60, { type: 'ellipse', label: { text: long }, fontSize: 16 })])), ['text-overflow']);
  assert.deepEqual(checkLayout([box('d', 0, 0, 209, 100, { type: 'diamond', label: { text: 'Allowed?' }, fontSize: 16 })]).issues, [], 'a short label fits a diamond');
});

await check('a label the browser measured, wrapped on several lines, in a diamond or an ellipse is trusted', () => {
  const measured = (shape, text, w, h) => [{ ...shape, boundElements: [{ id: 't', type: 'text' }] }, { id: 't', type: 'text', x: 10, y: 10, width: w, height: h, containerId: shape.id, text, fontSize: 16 }];
  const diamond = box('d', 0, 0, 326, 203, { type: 'diamond' });
  assert.deepEqual(checkLayout(measured(diamond, 'Is the creation allowed for this trigger?', 150, 75)).issues, []);
  assert.deepEqual(checkLayout(measured(box('e', 0, 0, 68, 68, { type: 'ellipse' }), 'End', 37, 25)).issues, []);
});

await check('a measured label of narrow glyphs is not taken for a stale one, and a diamond sized for its label is not called oversized', () => {
  const narrow = { id: 't', type: 'text', x: 10, y: 10, width: 73, height: 25, containerId: 'r', text: 'llllllllll iiii', fontSize: 20 };
  assert.deepEqual(checkLayout([{ ...box('r', 0, 0, 110, 50), boundElements: [{ id: 't', type: 'text' }] }, narrow]).issues, []);
  // layout_diagram gives a decision about 2.2 times the label, and an ellipse 1.8 times: neither is too big for it.
  assert.deepEqual(checkLayout([box('d', 0, 0, 780, 100, { type: 'diamond', label: { text: 'Is the user signed in and verified?' }, fontSize: 16 })]).issues, []);
});

await check('a label renamed to a longer text keeps its old measure from the browser, which the checker does not trust', () => {
  const stale = { id: 't', type: 'text', x: 20, y: 30, width: 60, height: 20, containerId: 'd', text: 'Creation allowed for this trigger?', fontSize: 16 };
  const report = checkLayout([{ ...box('d', 0, 0, 160, 100, { type: 'diamond' }), boundElements: [{ id: 't', type: 'text' }] }, stale]);
  assert.deepEqual(kinds(report), ['text-overflow'], 'not oversized, as it was when the old size was believed');
});

await check('an arrow joined to a shape but left behind by a move is reported, as is one that stops a few pixels short', () => {
  const link = (x, w, extra = {}) => ({ id: 'ar', type: 'arrow', x, y: 40, width: w, height: 0, points: [[0, 0], [w, 0]], start: { id: 'a' }, end: { id: 'b' }, ...extra });
  const shapes = [box('a', 0, 0, 160, 80, { text: 'Web app' }), box('b', 300, 0, 160, 80, { text: 'API' })];
  assert.deepEqual(checkLayout([...shapes, link(168, 124)]).issues, []);
  assert.deepEqual(checkLayout([...shapes, link(165, 126)]).issues, [], 'a few pixels short is the gap');
  const left = checkLayout([...shapes.map(s => (s.id === 'b' ? { ...s, x: 600, y: 100 } : s)), link(168, 124)]);
  assert.deepEqual(kinds(left), ['detached-arrow']);
  assert.match(left.issues[0].message, /ends \d+ px from/);
});

await check('a bound text element that was measured by the browser is trusted over the estimate', () => {
  const report = checkLayout([{ ...box('a', 0, 0, 200, 80), boundElements: [{ id: 't', type: 'text' }] },
    { id: 't', type: 'text', x: 20, y: 20, width: 260, height: 25, text: 'Too wide', containerId: 'a', fontSize: 20 }]);
  assert.deepEqual(kinds(report), ['text-overflow']);
});

await check('shapes on top of each other are reported; a zone that holds shapes and a label inside a shape are not', () => {
  const overlapping = checkLayout([box('a', 0, 0), box('b', 100, 40)]);
  assert.deepEqual(kinds(overlapping), ['overlap']);
  const zone = checkLayout([box('zone', -40, -40, 600, 300, { backgroundColor: '#e9ecef' }), box('a', 0, 0), box('b', 300, 0),
    { id: 'free', type: 'text', x: 10, y: 10, width: 60, height: 20, text: 'Hi' }]);
  assert.deepEqual(zone.issues.filter(i => i.kind === 'overlap'), []);
});

await check('an arrow through a shape it does not join is reported; one that goes round, or only touches its own ends, is not', () => {
  const wall = box('w', 200, -60, 40, 220);
  const through = checkLayout([box('a', 0, 0), wall, box('b', 300, 0),
    { id: 'ar', type: 'arrow', x: 168, y: 40, width: 124, height: 0, points: [[0, 0], [124, 0]], start: { id: 'a' }, end: { id: 'b' } }]);
  assert.ok(kinds(through).includes('arrow-crosses-shape'));
  const around = checkLayout([box('a', 0, 0), wall, box('b', 300, 0),
    { id: 'ar', type: 'arrow', x: 80, y: -8, width: 300, height: 0, points: [[0, 0], [0, -80], [300, -80], [300, 0]], start: { id: 'a' }, end: { id: 'b' } }]);
  assert.ok(!kinds(around).includes('arrow-crosses-shape'));
});

await check('cramped neighbours, an oversized box, a clipped element and an arrow joined to nothing are reported', () => {
  const report = checkLayout([box('a', 0, 0, 100, 60, { text: 'A' }), box('b', 108, 0, 100, 60, { text: 'B' }),
    box('big', 0, 300, 600, 400, { text: 'Hi' }),
    { id: 'fr', type: 'frame', name: 'Tab', x: 1000, y: 0, width: 300, height: 200 }, box('out', 1200, 50, 300, 100, { frameId: 'fr', text: 'Out' }),
    { id: 'loose', type: 'arrow', x: 2000, y: 2000, width: 100, height: 0, points: [[0, 0], [100, 0]] }]);
  for (const kind of ['cramped', 'oversized', 'outside-frame', 'unattached-arrow']) assert.ok(kinds(report).includes(kind), kind);
});

await check('shapes on different frames are not cramped by each other', () => {
  const report = checkLayout([box('a', 0, 0, 100, 60, { frameId: 'f1' }), box('b', 110, 0, 100, 60, { frameId: 'f2' })]);
  assert.deepEqual(report.issues.filter(i => i.kind === 'cramped'), []);
});

await check('a canvas of thousands of elements with long diagonal arrows is checked in good time', () => {
  const shapes = Array.from({ length: 2000 }, (_, i) => box(`s${i}`, (i % 50) * 200, Math.floor(i / 50) * 120, 160, 80));
  const arrows = Array.from({ length: 500 }, (_, i) => ({ id: `a${i}`, type: 'arrow', x: 0, y: i * 8, width: 9000, height: 4000, points: [[0, 0], [9000, 4000]] }));
  const started = Date.now();
  checkLayout([...shapes, ...arrows]);
  // A worst case bounded by a sampling cap, not a benchmark: the limit is far above what it takes.
  assert.ok(Date.now() - started < 30000, `${Date.now() - started} ms`);
});

await check('the worst issues come first and a long list is cut with a count of what was left out', () => {
  const crowd = Array.from({ length: 12 }, (_, i) => box(`s${i}`, i * 10, 0, 80, 60));
  const report = checkLayout([...crowd, box('t', 0, 500, 60, 30, { text: 'A very long label indeed', fontSize: 20 })]);
  assert.equal(report.issues[0].kind, 'text-overflow');
  assert.equal(report.issues.length, 25);
  assert.ok(report.omitted && Object.values(report.omitted).reduce((a, b) => a + b, 0) > 0);
});

await check('arrows that share a shape and cross are reported; a crossing between strangers, and a trunk lying together, are not', () => {
  const [s, l, r] = [box('s', 200, 0), box('l', 0, 300), box('r', 400, 300)];
  const to = (id, target, points, x, y) => ({ id, type: 'arrow', x, y, width: 0, height: 0, points, start: { id: 's' }, end: { id: target } });
  const swapped = [s, l, r, to('a', 'l', [[0, 0], [0, 80], [-200, 80], [-200, 210]], 340, 80), to('b', 'r', [[0, 0], [0, 100], [200, 100], [200, 210]], 240, 80)];
  assert.equal(checkLayout(swapped).issues.filter(i => i.kind === 'crossing-arrows').length, 1);
  const strangers = [box('p', 0, 0), box('q', 0, 200), box('x', 300, 0), box('y', 300, 200), { id: 'h', type: 'arrow', x: 0, y: 100, width: 300, height: 0, points: [[0, 0], [300, 0]], start: { id: 'p' }, end: { id: 'y' } }, { id: 'v', type: 'arrow', x: 150, y: 0, width: 0, height: 300, points: [[0, 0], [0, 300]], start: { id: 'x' }, end: { id: 'q' } }];
  assert.equal(checkLayout(strangers).issues.filter(i => i.kind === 'crossing-arrows').length, 0);
  const trunk = [s, l, r, to('a', 'l', [[0, 0], [0, 100], [-200, 100], [-200, 210]], 300, 80), to('b', 'r', [[0, 0], [0, 100], [100, 100], [100, 210]], 300, 80)];
  assert.equal(checkLayout(trunk).issues.filter(i => i.kind === 'crossing-arrows').length, 0, 'a shared first stretch and a branch is not a crossing');
});

await check('the title bar of a table is as wide as its rows and is not called oversized, and a crossing says what will not help', () => {
  const header = { id: 'h', type: 'rectangle', x: 0, y: 0, width: 480, height: 40, text: 'files', customData: { intent: { id: 't', part: 'header' } } };
  assert.equal(checkLayout([header]).issues.filter(i => i.kind === 'oversized').length, 0);
  assert.equal(checkLayout([{ ...header, customData: undefined }]).issues.filter(i => i.kind === 'oversized').length, 1, 'a plain box that wide for its label still is');
});

// ---- through the server ----
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', EXPRESS_SERVER_URL: base, ENABLE_CANVAS_SYNC: 'true' };
const child = spawn('node', [join(root, 'dist', 'server.js')], { env, stdio: 'ignore' });
try {
  const deadline = Date.now() + 20000;
  for (;;) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('the server did not start');
    await new Promise(r => setTimeout(r, 100));
  }
  await fetch(`${base}/api/elements/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: [
    { id: 'fa', type: 'frame', name: 'Alpha', x: 0, y: 0, width: 600, height: 300 }, box('in1', 20, 20, 100, 60, { frameId: 'fa' }), box('in2', 60, 40, 100, 60, { frameId: 'fa' }),
    box('elsewhere1', 2000, 0), box('elsewhere2', 2050, 20)] }) });

  await check('the MCP tool and the CLI report the same, and a frame limits the check to it', async () => {
    const call = async args => {
      const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'check_layout', arguments: args } }) });
      const line = (await res.text()).split('\n').find(l => l.startsWith('data: '));
      return JSON.parse(JSON.parse(line.slice(6)).result.content[0].text);
    };
    const whole = await call({});
    assert.equal(whole.issues.filter(i => i.kind === 'overlap').length, 2);
    const inFrame = await call({ frame: 'Alpha' });
    assert.deepEqual(inFrame.issues.filter(i => i.kind === 'overlap').map(i => i.ids.sort().join()), ['in1,in2']);
    const cli = spawnSync('node', [join(root, 'dist', 'bin.js'), 'check', '--frame', 'Alpha'], { env: { ...env, DAIGRAM_NO_AUTOSTART: '1' }, encoding: 'utf8' });
    assert.equal(cli.status, 0, cli.stderr);
    assert.deepEqual(JSON.parse(cli.stdout).issues.map(i => i.kind), inFrame.issues.map(i => i.kind));
  });

  await check('route_arrows gives the ends that meet a side the order of where the arrows go, so they do not cross, and trunk leaves them together', async () => {
    const send = (method, path, body) => fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }).then(r => r.json());
    await send('DELETE', '/api/elements/clear');
    // The right-hand target is drawn first, the left-hand one second: id order is the wrong order for the places.
    await send('POST', '/api/elements/batch', { elements: [box('top', 200, 0, 200, 80), box('lo', 0, 300), box('hi', 480, 300, 160, 80),
      { id: 'a-right', type: 'arrow', x: 0, y: 0, start: { id: 'top' }, end: { id: 'hi' }, elbowed: true }, { id: 'b-left', type: 'arrow', x: 0, y: 0, start: { id: 'top' }, end: { id: 'lo' }, elbowed: true }] });
    const routed = await send('POST', '/api/elements/route', { ids: ['a-right', 'b-left'] });
    assert.deepEqual(routed.skipped, []);
    const scene = (await send('GET', '/api/elements')).elements;
    assert.equal(checkLayout(scene).issues.filter(i => i.kind === 'crossing-arrows').length, 0, JSON.stringify(checkLayout(scene).issues));
    const firstX = id => { const a = scene.find(e => e.id === id); return a.x + a.points[0][0]; };
    assert.ok(firstX('b-left') < firstX('a-right'), 'the arrow going left leaves to the left');

    const together = await send('POST', '/api/elements/route', { ids: ['a-right', 'b-left'], trunk: true });
    assert.deepEqual(together.skipped, []);
    const after = (await send('GET', '/api/elements')).elements;
    assert.ok(after.filter(e => e.type === 'arrow').every(a => a.customData?.trunk === true));
    assert.equal(checkLayout(after).issues.filter(i => i.kind === 'crossing-arrows').length, 0);
    const again = await send('POST', '/api/elements/route', { ids: ['a-right', 'b-left'] });
    assert.deepEqual(again.skipped, []);
    assert.ok((await send('GET', '/api/elements')).elements.filter(e => e.type === 'arrow').every(a => a.customData?.trunk === undefined), 'routing without trunk clears it');
  });

  await check('create_container draws a titled zone behind the shapes, groups it with them, and leaves them joinable', async () => {
    const send = (method, path, body) => fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }).then(r => r.json());
    const mcp = async (name, args) => {
      const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
      const result = JSON.parse(JSON.parse((await res.text()).split('\n').find(l => l.startsWith('data: ')).slice(6)).result.content[0].text);
      return result;
    };
    await send('DELETE', '/api/elements/clear');
    await send('POST', '/api/elements/batch', { elements: [box('x', 100, 100, 120, 60, { groupIds: ['own'] }), box('y', 300, 100, 120, 60), box('out', 700, 100)] });
    const made = await mcp('create_container', { ids: ['x', 'y'], title: 'Backend', color: 'blue' });
    assert.equal(made.success, true, JSON.stringify(made));
    const scene = (await send('GET', '/api/elements')).elements;
    const zone = scene.find(e => e.id === made.containerId);
    assert.deepEqual([zone.x < 100, zone.y < 100, zone.x + zone.width > 420, zone.y + zone.height > 160], [true, true, true, true], 'it holds both shapes');
    assert.equal(scene.find(e => e.id === made.titleId).text, 'Backend');
    for (const id of ['x', 'y', made.containerId, made.titleId]) assert.ok(scene.find(e => e.id === id).groupIds.includes(made.groupId), `${id} is in the group`);
    assert.deepEqual(scene.find(e => e.id === 'x').groupIds, ['own', made.groupId], 'a shape keeps the group it was in, and the zone group comes after');
    assert.equal(scene.find(e => e.id === 'out').groupIds?.length ?? 0, 0, 'a shape outside is left alone');
    assert.ok(scene.findIndex(e => e.id === made.containerId) < scene.findIndex(e => e.id === 'x'), 'the zone is behind the shapes');
    assert.equal(checkLayout(scene).issues.filter(i => i.kind === 'overlap').length, 0);
    const bad = await mcp('create_container', { ids: ['x', 'nope'], title: 'Z' }).catch(error => ({ error: String(error) }));
    assert.ok(bad.success !== true);
  });

  await check('the CLI takes the options of arrange container and arrange route --trunk, and status says which canvas its counts are of', async () => {
    const send = (method, path, body) => fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }).then(r => r.json());
    await send('DELETE', '/api/elements/clear');
    await send('POST', '/api/elements/batch', { elements: [box('p', 100, 100), box('q', 400, 100)] });
    const cli = (...args) => spawnSync('node', [join(root, 'dist', 'bin.js'), ...args], { env: { ...env, DAIGRAM_NO_AUTOSTART: '1' }, encoding: 'utf8' });
    const container = cli('arrange', 'container', '--ids', 'p,q', '--title', 'Backend', '--color', 'blue', '--padding', '30');
    assert.equal(container.status, 0, container.stderr);
    assert.equal(JSON.parse(container.stdout).success, true);
    const scene = (await send('GET', '/api/elements')).elements;
    assert.ok(scene.some(e => e.type === 'text' && e.text === 'Backend'));
    await send('POST', '/api/elements/batch', { elements: [{ id: 'ar', type: 'arrow', x: 0, y: 0, start: { id: 'p' }, end: { id: 'q' }, elbowed: true }] });
    const route = cli('arrange', 'route', '--ids', 'ar', '--trunk');
    assert.equal(route.status, 0, route.stderr);
    assert.equal((await send('GET', '/api/elements')).elements.find(e => e.id === 'ar').customData.trunk, true);
    const status = JSON.parse(cli('status').stdout);
    assert.equal(status.canvas, 'main');
    assert.ok(!('elementCount' in status) && !('websocketClients' in status), 'one name for each count');
  });

  await check('a label renamed to a longer text loses its old size, so the checker sees that it no longer fits', async () => {
    const send = (method, path, body) => fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }).then(r => r.json());
    await send('DELETE', '/api/elements/clear');
    await send('POST', '/api/elements/sync', { elements: [
      { id: 'dia', type: 'diamond', x: 100, y: 100, width: 200, height: 120, boundElements: [{ type: 'text', id: 'dia-label' }] },
      { id: 'dia-label', type: 'text', x: 150, y: 140, width: 60, height: 25, text: 'Go on', originalText: 'Go on', fontSize: 20, containerId: 'dia' },
      { id: 'free', type: 'text', x: 600, y: 100, width: 40, height: 25, text: 'Hi', originalText: 'Hi', fontSize: 20 }
    ] });
    await send('PUT', '/api/elements/dia-label', { text: 'Is the request authenticated and allowed' });
    await send('PUT', '/api/elements/free', { text: 'A much longer free text' });
    const scene = (await send('GET', '/api/elements')).elements;
    assert.ok(scene.find(e => e.id === 'dia-label').width === undefined, 'a label has no size until it is measured again');
    assert.ok(scene.find(e => e.id === 'free').width > 100, 'a free text has the size of its new text');
    assert.ok(checkLayout(scene).issues.some(i => i.kind === 'text-overflow' && i.ids.includes('dia')), 'the diamond is too small for the new label');
    await send('PUT', '/api/elements/free', { text: 'A much longer free text', fontSize: 20 });
    const kept = (await send('GET', '/api/elements')).elements.find(e => e.id === 'free');
    assert.equal(kept.width, scene.find(e => e.id === 'free').width, 'the same text sent again keeps the size it has');
  });
} finally {
  child.kill('SIGTERM');
}
process.exit(failed ? 1 : 0);
