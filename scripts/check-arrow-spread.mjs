#!/usr/bin/env node
// Arrows routed together that run on one another are fanned apart, keeping their ends and their first and last runs.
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
  spreadParallel([a, b]);
  const [pa, pb] = [absolute(a), absolute(b)];
  assert.notEqual(pa[1][0], pb[1][0]);
  assert.equal(Math.abs(pa[1][0] - pb[1][0]), 10);
  assert.deepEqual([pa[0], pa.at(-1), pb[0], pb.at(-1)], [[0, 0], [150, 200], [0, 100], [150, 200]]);
  assert.ok(pa.every((p, i) => i === 0 || i === pa.length - 1 || p[0] === pa[1][0] || p[1] === pa[i - 1][1] || p[1] === pa[i + 1]?.[1]), 'still right-angled');
  assert.deepEqual([pa[1][1], pa[2][1]], [0, 200]);
  assert.equal(a.width, Math.max(...a.points.map(p => p[0])) - Math.min(...a.points.map(p => p[0])));
});

check('three arrows on one run fan out evenly around it', () => {
  const list = [0, 1, 2].map(i => arrow(`a${i}`, [0, 50 * i], [100, 50 * i], [100, 300], [140, 300]));
  spreadParallel(list);
  assert.deepEqual(list.map(a => absolute(a)[1][0]), [90, 100, 110]);
});

check('arrows that only touch, or run on different lines, are left alone', () => {
  const [a, b, c] = [arrow('a', [0, 0], [100, 0], [100, 100], [150, 100]), arrow('b', [0, 200], [100, 200], [100, 300], [150, 300]), arrow('c', [0, 50], [120, 50], [120, 100], [150, 100])];
  const before = JSON.stringify([a, b, c]);
  spreadParallel([a, b, c]);
  assert.equal(JSON.stringify([a, b, c]), before);
});

check('a straight arrow or one with one bend is not touched, and one arrow alone is not moved', () => {
  const [a, b] = [arrow('a', [0, 0], [100, 0]), arrow('b', [0, 10], [100, 10], [100, 50])];
  const before = JSON.stringify([a, b]);
  spreadParallel([a, b]);
  assert.equal(JSON.stringify([a, b]), before);
});

check('horizontal runs are fanned too', () => {
  const [a, b] = [arrow('a', [0, 0], [0, 100], [200, 100], [200, 160]), arrow('b', [30, 0], [30, 100], [200, 100], [200, 160])];
  spreadParallel([a, b]);
  assert.equal(Math.abs(absolute(a)[1][1] - absolute(b)[1][1]), 10);
  assert.deepEqual([absolute(a).at(-1), absolute(b).at(-1)], [[200, 160], [200, 160]]);
});

check('an arrow whose last run would shrink to nothing or turn round is left as it was', () => {
  // The run before the last is shared by five arrows, so the last one would be moved 16 px towards the target, more than the 10 px last run.
  const list = [0, 1, 2, 3, 4].map(i => arrow(`a${i}`, [0, 40 * i], [100, 40 * i], [100, 400], [110, 400]));
  const before = list.map(a => JSON.stringify(a));
  spreadParallel(list);
  list.forEach((a, i) => {
    const path = absolute(a);
    assert.deepEqual(path.at(-1), [110, 400]);
    assert.ok(path.at(-1)[0] - path.at(-2)[0] > 0, 'the last run still points the same way');
    if (i === 4) assert.equal(JSON.stringify(a), before[i], 'the arrow that would have turned round is not moved');
  });
  assert.ok(list.some((a, i) => JSON.stringify(a) !== before[i]), 'the arrows that can be moved are');
});

check('the arrows of a fan are ordered so that those coming from the left are on the left', () => {
  const [left, right] = [arrow('left', [0, 0], [100, 0], [100, 200], [150, 200]), arrow('right', [200, 0], [100, 0], [100, 200], [150, 200])];
  // Both start on y 0, one from each side, and share the run at x 100; the other order would make them cross.
  spreadParallel([right, left]);
  assert.ok(absolute(left)[1][0] < absolute(right)[1][0]);
});

process.exit(failed ? 1 : 0);
