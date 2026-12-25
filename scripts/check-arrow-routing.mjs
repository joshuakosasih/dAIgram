#!/usr/bin/env node
// The orthogonal arrow router: on its own (right angles, clear of shapes, few bends, honest when there is no way), then in the server.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeOrthogonal } from '../dist/core/arrow-routing.js';
import { freePort } from './lib/free-port.mjs';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

const rect = (x, y, width = 100, height = 60) => ({ x, y, width, height });
const bends = path => path.length - 2;
const rightAngled = path => path.slice(1).every((p, i) => p[0] === path[i][0] || p[1] === path[i][1]);
// Whether any segment passes through the inside of a shape.
const crosses = (path, r) => path.slice(1).some((p, i) => {
  const [a, b] = [path[i], p];
  const [x0, x1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
  const [y0, y1] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  return x1 > r.x && x0 < r.x + r.width && y1 > r.y && y0 < r.y + r.height;
});

await check('a shape smaller than an arrow needs beside it still joins a larger one with a straight line', () => {
  const at = (x, y, width, height) => ({ x, y, width, height });
  assert.equal(routeOrthogonal(at(0, 0, 50, 20), at(200, -20, 160, 200), []).length, 2);
  // A dragged shape sits at fractions, where the shared range can round to just under the shape's own side.
  assert.equal(routeOrthogonal(at(0, 111.37583268362694, 50, 20), at(200, 91.37583268362694, 160, 200), []).length, 2);
});

await check('an arrow meets a diamond or an ellipse at the middle of a side, where it touches its box, and a straight line is kept when the middles line up', () => {
  const above = rect(0, 0, 160, 80);
  const diamond = rect(60, 300, 209, 100); // its middle is x 164.5, off the rectangle's middle (80)
  const path = routeOrthogonal(above, diamond, [], { toRound: true });
  const end = path.at(-1);
  assert.equal(end[0], 164.5, 'at the vertex, not at the middle of the shared range');
  assert.equal(end[1], diamond.y - 8);
  assert.ok(rightAngled(path));
  // The other way round, and with both round, the arrow still ends at a middle.
  const back = routeOrthogonal(diamond, above, [], { fromRound: true });
  assert.equal(back[0][0], 164.5);
  const both = routeOrthogonal(rect(0, 0, 100, 60), rect(10, 300, 100, 60), [], { fromRound: true, toRound: true });
  assert.deepEqual([both[0][0], both.at(-1)[0]], [50, 60]);
  assert.equal(routeOrthogonal(rect(0, 0, 100, 60), rect(0, 300, 100, 60), [], { fromRound: true, toRound: true }).length, 2, 'level middles are one straight segment');
});

await check('shapes side by side and level: one straight segment, ending a gap short of both', () => {
  const path = routeOrthogonal(rect(0, 0), rect(300, 0), []);
  assert.deepEqual(path, [[108, 30], [292, 30]]);
});

await check('level but not aligned: still straight where the shapes overlap in height', () => {
  const path = routeOrthogonal(rect(0, 0), rect(300, 30), []);
  assert.equal(bends(path), 0);
  assert.ok(path[0][1] >= 30 && path[0][1] <= 60);
});

await check('diagonal: right-angled with one or two bends', () => {
  const path = routeOrthogonal(rect(0, 0), rect(300, 200), []);
  assert.ok(rightAngled(path));
  assert.ok(bends(path) <= 2, `${bends(path)} bends`);
});

await check('a shape in the way: the path goes round it and does not touch it', () => {
  const [a, wall, b] = [rect(0, 0), rect(150, -50, 40, 160), rect(300, 0)];
  const path = routeOrthogonal(a, b, [wall]);
  assert.ok(path && rightAngled(path));
  assert.ok(!crosses(path, wall), JSON.stringify(path));
  assert.ok(!crosses(path, a) && !crosses(path.slice(1), b));
});

await check('a run of shapes in a row: it passes above or below the lot, not between', () => {
  const row = [rect(150, 0, 60, 60), rect(230, 0, 60, 60)];
  const path = routeOrthogonal(rect(0, 0), rect(400, 0), row);
  assert.ok(path && row.every(r => !crosses(path, r)));
});

await check('the cheapest side is chosen: a target below leaves from the bottom, not round the back', () => {
  const path = routeOrthogonal(rect(0, 0), rect(0, 300), []);
  assert.deepEqual(path.length, 2);
  assert.equal(path[0][0], path[1][0]);
});

await check('a backdrop that contains an end is not an obstacle', () => {
  const backdrop = rect(-50, -50, 600, 300);
  const path = routeOrthogonal(rect(0, 0), rect(300, 0), [backdrop]);
  assert.deepEqual(path, [[108, 30], [292, 30]]);
});

await check('walled in: no route, so the caller keeps a straight arrow', () => {
  const a = rect(0, 0, 60, 60);
  const ring = [rect(-150, -150, 360, 30), rect(-150, 180, 360, 30), rect(-150, -120, 30, 300), rect(180, -120, 30, 300)];
  assert.equal(routeOrthogonal(a, rect(400, 0), ring.map(r => ({ ...r }))), null);
});

await check('a thin wall right in front of a port is not crossed by the first stretch', () => {
  const wall = rect(115, -500, 4, 1000);
  const path = routeOrthogonal(rect(0, 0), rect(400, 0), [wall]);
  assert.ok(path === null || !crosses(path, wall), JSON.stringify(path));
});

await check('a path that detours far is checked against shapes outside the nearby region', () => {
  const [wall, bar] = [rect(200, -1000, 40, 2060), rect(-600, -1020, 1600, 10)];
  const path = routeOrthogonal(rect(0, 0), rect(400, 0), [wall, bar]);
  assert.ok(path === null || (!crosses(path, wall) && !crosses(path, bar)), JSON.stringify(path));
});

await check('whatever the layout, a returned path is right-angled and never inside a shape (random scenes)', () => {
  let seed = 7;
  const random = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  for (let round = 0; round < 300; round++) {
    const shapes = Array.from({ length: 2 + Math.floor(random() * 14) }, () => rect(Math.floor(random() * 900), Math.floor(random() * 600), 20 + Math.floor(random() * 180), 20 + Math.floor(random() * 120)));
    const [a, b, ...others] = shapes;
    const path = routeOrthogonal(a, b, others);
    if (!path) continue;
    assert.ok(rightAngled(path), `round ${round}`);
    // Shapes that contain an end are backdrops and may be crossed.
    const solid = others.filter(o => !(o.x <= a.x && o.y <= a.y && o.x + o.width >= a.x + a.width && o.y + o.height >= a.y + a.height) && !(o.x <= b.x && o.y <= b.y && o.x + o.width >= b.x + b.width && o.y + o.height >= b.y + b.height));
    for (const o of solid) assert.ok(!crosses(path, o), `round ${round}: ${JSON.stringify({ path, o })}`);
  }
});

await check('a large scene is routed in good time', () => {
  const shapes = Array.from({ length: 400 }, (_, i) => rect((i % 20) * 140, Math.floor(i / 20) * 100, 100, 60));
  const started = Date.now();
  const path = routeOrthogonal(shapes[0], shapes[399], shapes.slice(1, 399));
  assert.ok(Date.now() - started < 10000, `${Date.now() - started} ms`);
  assert.ok(path === null || rightAngled(path));
});

// ---- in the server ----
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', EXPRESS_SERVER_URL: base, ENABLE_CANVAS_SYNC: 'true' };
const child = spawn('node', [join(root, 'dist', 'server.js')], { env, stdio: 'ignore' });
const post = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const put = (id, body) => fetch(`${base}/api/elements/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const find = async id => (await (await fetch(`${base}/api/elements`)).json()).elements.find(e => e.id === id);
const absolute = arrow => arrow.points.map(([px, py]) => [arrow.x + px, arrow.y + py]);
const shape = (id, x, y, w = 100, h = 60) => ({ id, type: 'rectangle', x, y, width: w, height: h });

try {
  const deadline = Date.now() + 20000;
  for (;;) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('the server did not start');
    await new Promise(r => setTimeout(r, 100));
  }

  await check('an elbowed arrow between two shapes is routed round the shape in between, and follows a moved end', async () => {
    await post('/api/elements/batch', { elements: [shape('A', 0, 0), shape('W', 200, -60, 40, 180), shape('C', 400, 0),
      { id: 'ar', type: 'arrow', x: 0, y: 0, width: 10, height: 0, start: { id: 'A' }, end: { id: 'C' }, elbowed: true }] });
    const arrow = await find('ar');
    const path = absolute(arrow);
    assert.ok(rightAngled(path), JSON.stringify(path));
    assert.ok(!crosses(path, await find('W')), 'not through the wall');
    assert.ok(path.length > 2);
    assert.equal(arrow.elbowed, true);
    await put('C', { y: 200 });
    const moved = absolute(await find('ar'));
    assert.ok(rightAngled(moved) && !crosses(moved, await find('W')));
    assert.ok(Math.abs(moved.at(-1)[1] - 230) < 40, 'it ends at the moved shape');
  });

  await check('a plain arrow is still a straight line', async () => {
    await post('/api/elements/batch', { elements: [shape('P', 0, 600), shape('Q', 300, 700), { id: 'pl', type: 'arrow', x: 0, y: 0, width: 10, height: 0, start: { id: 'P' }, end: { id: 'Q' } }] });
    assert.equal((await find('pl')).points.length, 2);
  });

  await check('route_arrows tidies an arrow after the layout changed, including one the browser saved with bindings only', async () => {
    await post('/api/elements/batch', { elements: [shape('S', 0, 1000), shape('T', 400, 1000), shape('Wall', 180, 960, 40, 140),
      { id: 'bound', type: 'arrow', x: 108, y: 1030, width: 284, height: 0, points: [[0, 0], [284, 0]], startBinding: { elementId: 'S', focus: 0, gap: 8 }, endBinding: { elementId: 'T', focus: 0, gap: 8 } }] });
    const result = await post('/api/elements/route', { ids: ['bound'] });
    assert.deepEqual(result.routed, ['bound']);
    const arrow = await find('bound');
    assert.ok(rightAngled(absolute(arrow)) && !crosses(absolute(arrow), await find('Wall')));
    assert.equal(arrow.elbowed, true);
    const everything = await post('/api/elements/route', {});
    assert.ok(everything.routed.includes('bound') && everything.routed.includes('ar'), 'with no ids, every elbowed arrow');
  });

  await check('route_arrows says which arrows it could not route and why', async () => {
    await post('/api/elements/batch', { elements: [{ id: 'loose', type: 'arrow', x: 0, y: 2000, width: 50, height: 0 }] });
    const result = await post('/api/elements/route', { ids: ['loose', 'S'] });
    assert.deepEqual(result.routed, []);
    assert.deepEqual(result.skipped.map(s => s.id).sort(), ['S', 'loose']);
    assert.equal((await fetch(`${base}/api/elements/route`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['nope'] }) })).status, 404);
  });

  await check('the MCP tool and the CLI route arrows too', async () => {
    const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'route_arrows', arguments: { ids: ['bound'] } } }) });
    assert.match(await res.text(), /routed/);
    const cli = spawnSync('node', [join(root, 'dist', 'bin.js'), 'arrange', 'route', '--ids', 'bound'], { env: { ...env, DAIGRAM_NO_AUTOSTART: '1' }, encoding: 'utf8' });
    assert.equal(cli.status, 0, cli.stderr);
    assert.deepEqual(JSON.parse(cli.stdout).routed, ['bound']);
  });
} finally {
  child.kill('SIGTERM');
}

process.exit(failed ? 1 : 0);
