#!/usr/bin/env node
// Arrows routed together that run on one another are fanned apart; their ends too, when they meet one side of a box at one point.
import assert from 'node:assert/strict';
import { spreadParallel } from '../dist/core/arrow-routing.js';

let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

const arrow = (id, ...path) => ({ id, type: 'arrow', x: path[0][0], y: path[0][1], points: path.map(([x, y]) => [x - path[0][0], y - path[0][1]]), width: 0, height: 0 });
const absolute = a => a.points.map(([x, y]) => [a.x + x, a.y + y]);

check('two arrows sharing a vertical run are moved apart, and their ends and first and last runs stay', () => {
  const [a, b] = [arrow('a', [0, 0], [100, 0], [100, 200], [150, 200]), arrow('b', [0, 100], [100, 100], [100, 200], [150, 200])];
  spreadParallel([a, b], new Map());
  const [pa, pb] = [absolute(a), absolute(b)];
  assert.equal(Math.abs(pa[1][0] - pb[1][0]), 10);
  assert.deepEqual([pa[0], pa.at(-1), pb[0], pb.at(-1)], [[0, 0], [150, 200], [0, 100], [150, 200]]);
  assert.ok(pa.every((p, i) => i === 0 || i === pa.length - 1 || p[0] === pa[1][0] || p[1] === pa[i - 1][1] || p[1] === pa[i + 1]?.[1]), 'still right-angled');
  assert.deepEqual([pa[1][1], pa[2][1]], [0, 200]);
  assert.equal(a.width, Math.max(...a.points.map(p => p[0])) - Math.min(...a.points.map(p => p[0])));
});

check('three arrows on one run fan out evenly around it', () => {
  const list = [0, 1, 2].map(i => arrow(`a${i}`, [0, 50 * i], [100, 50 * i], [100, 300], [140, 300]));
  spreadParallel(list, new Map());
  // The one that turns off the run lowest is on the left, so its stub crosses no trunk of the others.
  assert.deepEqual(list.map(a => absolute(a)[1][0]), [110, 100, 90]);
});

check('arrows that only touch, or run on different lines, are left alone', () => {
  const [a, b, c] = [arrow('a', [0, 0], [100, 0], [100, 100], [150, 100]), arrow('b', [0, 200], [100, 200], [100, 300], [150, 300]), arrow('c', [0, 50], [120, 50], [120, 100], [150, 100])];
  const before = JSON.stringify([a, b, c]);
  spreadParallel([a, b, c], new Map());
  assert.equal(JSON.stringify([a, b, c]), before);
});

check('a straight arrow or one with one bend is not touched, and one arrow alone is not moved', () => {
  const [a, b] = [arrow('a', [0, 0], [100, 0]), arrow('b', [0, 10], [100, 10], [100, 50])];
  const before = JSON.stringify([a, b]);
  spreadParallel([a, b], new Map());
  assert.equal(JSON.stringify([a, b]), before);
});

check('horizontal runs are fanned too', () => {
  const [a, b] = [arrow('a', [0, 0], [0, 100], [200, 100], [200, 160]), arrow('b', [30, 0], [30, 100], [200, 100], [200, 160])];
  spreadParallel([a, b], new Map());
  assert.equal(Math.abs(absolute(a)[1][1] - absolute(b)[1][1]), 10);
  assert.deepEqual([absolute(a).at(-1), absolute(b).at(-1)], [[200, 160], [200, 160]]);
});

check('an arrow whose last run would shrink to nothing or turn round is left as it was', () => {
  // The run before the last is shared by five arrows, so the last one would be moved 16 px towards the target, more than the 10 px last run.
  const list = [0, 1, 2, 3, 4].map(i => arrow(`a${i}`, [0, 40 * i], [100, 40 * i], [100, 400], [110, 400]));
  const before = list.map(a => JSON.stringify(a));
  spreadParallel(list, new Map());
  list.forEach(a => {
    const path = absolute(a);
    assert.deepEqual(path.at(-1), [110, 400]);
    assert.ok(path.at(-1)[0] - path.at(-2)[0] > 0, 'the last run still points the same way');
  });
  // The middle one does not move, and the two that would be moved towards the target, 8 and 16 px, would leave less than 6 px.
  assert.equal(list.filter((a, i) => JSON.stringify(a) === before[i]).length, 3);
  assert.equal(list.filter((a, i) => JSON.stringify(a) !== before[i]).length, 2, 'the two moved away from the target are');
});

// Where two arrows meet other than on the run they end on (the last), seen as horizontal or vertical segments.
const tangles = (list) => {
  let count = 0;
  const segments = a => absolute(a).slice(0, -1).map((p, k) => [p, absolute(a)[k + 1]]);
  const touches = ([p, q], [r, s]) => Math.max(Math.min(p[0], q[0]), Math.min(r[0], s[0])) <= Math.min(Math.max(p[0], q[0]), Math.max(r[0], s[0])) && Math.max(Math.min(p[1], q[1]), Math.min(r[1], s[1])) <= Math.min(Math.max(p[1], q[1]), Math.max(r[1], s[1]));
  list.forEach((a, i) => list.slice(i + 1).forEach(b => segments(a).slice(0, -1).forEach(x => segments(b).slice(0, -1).forEach(y => { if (touches(x, y)) count += 1; }))));
  return count;
};

check('the arrows of a fan are ordered so that those coming from the left are on the left', () => {
  const [left, right] = [arrow('left', [0, 0], [100, 0], [100, 200], [150, 200]), arrow('right', [200, 0], [100, 0], [100, 200], [150, 200])];
  // Both start on y 0, one from each side, and share the run at x 100; the other order would make them cross.
  spreadParallel([right, left], new Map());
  assert.ok(absolute(left)[1][0] < absolute(right)[1][0]);
  assert.equal(tangles([left, right]), 0);
});

check('three arrows that share a trunk and are fed from both sides are ordered so none cuts through another (the invitation, canvas and account arrows)', () => {
  // canvas comes in from the right on y 273, as does invitation.used_by from the left: used_by must be the left trunk.
  const canvas = arrow('canvas', [1043, 273], [1024, 273], [1024, 471], [966, 471]);
  const createdBy = arrow('created_by', [999, 171], [1024, 171], [1024, 471], [966, 471]);
  const usedBy = arrow('used_by', [999, 273], [1024, 273], [1024, 471], [966, 471]);
  spreadParallel([canvas, createdBy, usedBy], new Map());
  assert.equal(tangles([canvas, createdBy, usedBy]), 0);
  const trunk = a => absolute(a)[1][0];
  assert.ok(trunk(usedBy) < trunk(createdBy) && trunk(createdBy) < trunk(canvas));
  assert.deepEqual([canvas, createdBy, usedBy].map(a => absolute(a).at(-1)), [[966, 471], [966, 471], [966, 471]]);
});

check('runs a few px apart are fanned together, so the one routed on the wrong side is put on the right (as the arrows really came out of the router)', () => {
  // canvas.owner_id was routed 16 px left of the two invitation arrows, so its first run cut through both of theirs.
  const canvas = arrow('canvas', [1043, 273], [1013, 273], [1013, 471], [966, 471]);
  const createdBy = arrow('created_by', [999, 171], [1029, 171], [1029, 471], [966, 471]);
  const usedBy = arrow('used_by', [999, 273], [1029, 273], [1029, 471], [966, 471]);
  spreadParallel([canvas, createdBy, usedBy], new Map());
  assert.equal(tangles([canvas, createdBy, usedBy]), 0);
  const trunk = a => absolute(a)[1][0];
  assert.ok(trunk(usedBy) < trunk(createdBy) && trunk(createdBy) < trunk(canvas));
});

check('runs that only chain from one to the next, ending far apart, are not treated as one fan', () => {
  // x 0, 16, 32 and 48, each overlapping only the next one: not stacked, so left as they are.
  const list = [0, 1, 2, 3].map(i => arrow(`c${i}`, [-50, 60 * i], [16 * i, 60 * i], [16 * i, 60 * i + 100], [100, 60 * i + 100]));
  const before = JSON.stringify(list);
  spreadParallel(list, new Map());
  assert.equal(JSON.stringify(list), before);
});

check('no run moves further than the margin the router keeps clear, whatever order it is put in', () => {
  const list = [[0, 'a'], [8, 'b'], [16, 'c']].map(([x, id], i) => arrow(id, [i % 2 ? 200 : -200, 0], [x, 0], [x, 200], [i % 2 ? -200 : 200, 200]));
  const before = list.map(a => absolute(a)[1][0]);
  spreadParallel(list, new Map());
  list.forEach((a, i) => assert.ok(Math.abs(absolute(a)[1][0] - before[i]) <= 16, `${a.id} moved ${absolute(a)[1][0] - before[i]}`));
});

const box = (id, x, y, width, height, type = 'rectangle') => ({ id, type, x, y, width, height });
const joined = (id, from, to, ...path) => ({ ...arrow(id, ...path), start: { id: from }, end: { id: to } });

check('arrows meeting one side of a box at one point get a place each along it, in the order they come from so none cross, and stay on the side', () => {
  const api = box('api', 400, 100, 120, 100);
  const [a, b, c] = [joined('a', 'x', 'api', [0, 50], [300, 50], [300, 150], [400, 150]), joined('b', 'y', 'api', [0, 400], [200, 400], [200, 150], [400, 150]), joined('c', 'z', 'api', [0, 300], [350, 300], [350, 150], [400, 150])];
  spreadParallel([a, b, c], new Map([['api', api]]));
  const ends = [a, b, c].map(arrow => absolute(arrow).at(-1));
  assert.equal(new Set(ends.map(p => p[1])).size, 3, 'three different places');
  assert.ok(ends.every(p => p[0] === 400 && p[1] > 100 && p[1] < 200), 'on the left side of the box');
  // From above first; of the two from below, the one that bends furthest out (b) takes the higher place and runs round the other.
  assert.ok(ends[0][1] < ends[1][1] && ends[1][1] < ends[2][1], 'the arrow from above takes the highest place, and of those from below the outer bend is above the inner');
  const paths = [a, b, c].map(absolute);
  const crosses = ([p, q], [r, t]) => { const side = (u, v, w) => Math.sign((v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0])); return side(p, q, r) * side(p, q, t) < 0 && side(r, t, p) * side(r, t, q) < 0; };
  const segments = path => path.slice(1).map((point, k) => [path[k], point]);
  // b and c cross on their way (b climbs through the stretch c runs along), whatever places they get; the arrow from above crosses neither.
  for (const [i, j] of [[0, 1], [0, 2]]) assert.ok(!segments(paths[i]).some(x => segments(paths[j]).some(y => crosses(x, y))), `arrows ${i} and ${j} do not cross`);
});

check('an arrow arriving at a point and one leaving from it are told apart', () => {
  const rest = box('rest', 50, 100, 200, 60);
  const [into, out] = [joined('into', 'x', 'rest', [300, 0], [300, 130], [250, 130]), joined('out', 'rest', 'y', [250, 130], [300, 130], [300, 400], [450, 400])];
  spreadParallel([into, out], new Map([['rest', rest]]));
  assert.notEqual(absolute(into).at(-1)[1], absolute(out)[0][1]);
});

check('a round shape, a side too short for the arrows and arrows already apart are left as they are', () => {
  const make = shape => [joined('a', 'x', shape.id, [0, 50], [300, 50], [300, 150], [400, 150]), joined('b', 'y', shape.id, [0, 400], [200, 400], [200, 150], [400, 150])];
  for (const shape of [box('s', 400, 100, 120, 100, 'diamond'), box('s', 400, 140, 120, 20)]) {
    const arrows = make(shape);
    const before = arrows.map(absolute);
    spreadParallel(arrows, new Map([['s', shape]]));
    assert.deepEqual(arrows.map(absolute), before, shape.type);
  }
  const apart = [joined('a', 'x', 's', [0, 50], [300, 50], [300, 120], [400, 120]), joined('b', 'y', 's', [0, 400], [200, 400], [200, 180], [400, 180])];
  const before = apart.map(absolute);
  spreadParallel(apart, new Map([['s', box('s', 400, 100, 120, 100)]]));
  assert.deepEqual(apart.map(absolute), before);
});

check('an arrow that ends in a fan at both ends is placed at both', () => {
  const [p, q] = [box('p', 0, 100, 100, 100), box('q', 400, 100, 100, 100)];
  const mid = joined('mid', 'p', 'q', [100, 150], [200, 150], [200, 300], [300, 300], [300, 150], [400, 150]);
  const [pa, qa] = [joined('pa', 'x', 'p', [200, 400], [200, 150], [100, 150]), joined('qa', 'q', 'y', [400, 150], [300, 150], [300, 400], [500, 400])];
  spreadParallel([mid, pa, qa], new Map([['p', p], ['q', q]]));
  const [m, a, b] = [mid, pa, qa].map(absolute);
  assert.notEqual(m[0][1], a.at(-1)[1], 'apart where it leaves p');
  assert.notEqual(m.at(-1)[1], b[0][1], 'apart where it arrives at q');
  assert.ok(m[0][1] !== 150 && m.at(-1)[1] !== 150, 'moved at both ends, not put back by the second');
});

check('ends a px or two apart in depth are one fan', () => {
  const s = { id: 's', type: 'rectangle', x: 0, y: -80, width: 100, height: 80 };
  const [a, b] = [arrow('a', [50, 1], [50, 40], [20, 40], [20, 100]), arrow('b', [50, 0], [50, 40], [80, 40], [80, 100])];
  for (const one of [a, b]) one.start = { id: 's' };
  spreadParallel([a, b], new Map([['s', s]]));
  assert.deepEqual([absolute(a)[0][0], absolute(b)[0][0]], [43, 57]);
});

check('the fan at one end is ordered by where the fan at the other end has put the arrows', () => {
  const s = { id: 's', type: 'rectangle', x: 0, y: -80, width: 100, height: 80 };
  const t = { id: 't', type: 'rectangle', x: 200, y: 108, width: 100, height: 80 };
  const [a, b] = [arrow('a', [51, 0], [51, 40], [250, 40], [250, 100]), arrow('b', [50, 0], [50, 40], [251, 40], [251, 100])];
  for (const one of [a, b]) Object.assign(one, { start: { id: 's' }, end: { id: 't' } });
  spreadParallel([a, b], new Map([['s', s], ['t', t]]));
  assert.equal(Math.sign(absolute(a)[0][0] - absolute(b)[0][0]), Math.sign(absolute(a)[3][0] - absolute(b)[3][0]));
});

const labelled = (one, text) => Object.assign(one, { label: { text, fontSize: 14 } });

check('a run through another arrow\'s label is slid off it, and the ends stay', () => {
  const a = labelled(arrow('a', [100, 0], [100, 80]), 'charge');
  const b = arrow('b', [130, 0], [130, 40], [20, 40], [20, 80]);
  spreadParallel([b], new Map([['a', a], ['b', b]]));
  const path = absolute(b);
  assert.ok(Math.abs(path[1][1] - 40) >= 8, `the run is still at ${path[1][1]}`);
  assert.deepEqual([path[0], path.at(-1)], [[130, 0], [20, 80]]);
});

check('a label with nothing on it leaves every path as it was', () => {
  const a = labelled(arrow('a', [200, 0], [200, 80]), 'charge');
  const b = arrow('b', [130, 0], [130, 40], [20, 40], [20, 80]);
  const before = JSON.stringify(b);
  spreadParallel([b], new Map([['a', a], ['b', b]]));
  assert.equal(JSON.stringify(b), before);
});

check('a run is not slid into a shape, whatever that shape holds', () => {
  const a = labelled(arrow('a', [100, 0], [100, 80]), 'charge');
  const b = arrow('b', [130, 0], [130, 40], [20, 40], [20, 80]);
  // Without them the run goes 8 px down, or up, into one of these.
  const titled = (id, y) => [[id, { id, type: 'rectangle', x: 40, y, width: 40, height: 20 }], [`${id}t`, { id: `${id}t`, type: 'text', x: 45, y: y + 2, width: 20, height: 10 }]];
  spreadParallel([b], new Map([['a', a], ['b', b], ...titled('over', 14), ...titled('under', 46)]));
  const y = absolute(b)[1][1];
  assert.ok(y >= 34 && y <= 46, `the run went to ${y}`);
});

check('the stretch a trunk shares is not slid', () => {
  const a = labelled(arrow('a', [100, 0], [100, 80]), 'charge');
  const [b, c] = [20, 40].map(x => Object.assign(arrow(`t${x}`, [130, 0], [130, 40], [x, 40], [x, 80]), { customData: { trunk: true } }));
  const before = JSON.stringify([b, c]);
  spreadParallel([b, c], new Map([['a', a], ['t20', b], ['t40', c]]));
  assert.equal(JSON.stringify([b, c]), before);
});

process.exit(failed ? 1 : 0);
