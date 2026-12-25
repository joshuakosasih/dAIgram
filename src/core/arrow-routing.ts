import type { ServerElement } from '../types.js';
import { isShapeKind } from './shapes.js';
import { arrowEnds, arrowLabel, cross, labelAnchor, lettersOf, pathOf, segmentCrosses, type Box } from './layout-check.js';

export interface Rect { x: number; y: number; width: number; height: number }
export type Point = [number, number];

export interface RouteOptions {
  /** Space kept clear around every shape the path passes (default 16). */
  margin?: number;
  /** Space between a shape's edge and the arrow's end (default 8). */
  gap?: number;
  /** What a bend costs, in the units of length (default 30): fewer bends are preferred over a slightly shorter path. */
  bendCost?: number;
  /** The sides an end may use (default all): a row inside a table card is joined on its left or right only. */
  fromSides?: readonly Side[];
  toSides?: readonly Side[];
  /** An end on a diamond or an ellipse: it touches its box only at the middle of a side, so the arrow meets it there. */
  fromRound?: boolean;
  toRound?: boolean;
}

export type Side = 0 | 1 | 2 | 3; // top, right, bottom, left
const DIRECTION: readonly Point[] = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const REACH = 150;
const MAX_NODES = 40_000;

const overlap = (a0: number, a1: number, b0: number, b1: number): [number, number] | null => {
  const lo = Math.max(a0, b0);
  const hi = Math.min(a1, b1);
  return lo <= hi ? [lo, hi] : null;
};

const SHARED_MIN = 24;

// Where an arrow meets a side. When the two shapes face each other with their ranges overlapping, both ends use the
// middle of the shared range, so the arrow can run straight.
function port(rect: Rect, side: Side, other: Rect, round: boolean, otherRound: boolean): Point {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const shared = side % 2 === 1
    ? overlap(rect.y, rect.y + rect.height, other.y, other.y + other.height)
    : overlap(rect.x, rect.x + rect.width, other.x, other.x + other.width);
  let along: number | undefined;
  // A sliver of a shared range would put the end on the corner, with no room to move it off another arrow's. The
  // tolerance is for shapes at fractional positions, where the range rounds to just under the shape's own side.
  const own = side % 2 === 1 ? rect.height : rect.width;
  const theirs = side % 2 === 1 ? other.height : other.width;
  if (shared && shared[1] - shared[0] >= Math.min(SHARED_MIN, own, theirs) - 0.01 && !round) {
    // A round neighbour is met at its middle, if that is within the shared range, so a straight arrow can reach it.
    const aim = side % 2 === 1 ? other.y + other.height / 2 : other.x + other.width / 2;
    along = otherRound && aim >= shared[0] && aim <= shared[1] ? aim : (shared[0] + shared[1]) / 2;
  }
  if (side === 0) return [along ?? cx, rect.y];
  if (side === 2) return [along ?? cx, rect.y + rect.height];
  return side === 1 ? [rect.x + rect.width, along ?? cy] : [rect.x, along ?? cy];
}

const contains = (outer: Rect, inner: Rect): boolean =>
  outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height;

const touches = (a: Rect, b: Rect, reach: number): boolean =>
  a.x - reach < b.x + b.width && a.x + a.width + reach > b.x && a.y - reach < b.y + b.height && a.y + a.height + reach > b.y;

// A binary min-heap of [priority, state].
class Heap {
  private items: Array<[number, number]> = [];
  get size(): number { return this.items.length; }
  push(priority: number, state: number): void {
    const items = this.items;
    items.push([priority, state]);
    let i = items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (items[parent]![0] <= items[i]![0]) break;
      [items[parent], items[i]] = [items[i]!, items[parent]!];
      i = parent;
    }
  }
  pop(): [number, number] {
    const items = this.items;
    const top = items[0]!;
    const last = items.pop()!;
    if (items.length > 0) {
      items[0] = last;
      let i = 0;
      for (;;) {
        const [l, r] = [2 * i + 1, 2 * i + 2];
        let smallest = i;
        if (l < items.length && items[l]![0] < items[smallest]![0]) smallest = l;
        if (r < items.length && items[r]![0] < items[smallest]![0]) smallest = r;
        if (smallest === i) break;
        [items[smallest], items[i]] = [items[i]!, items[smallest]!];
        i = smallest;
      }
    }
    return top;
  }
}

// The cheapest right-angled path between two points that stays out of the blocked rectangles (they may be touched).
function shortestPath(from: Point, to: Point, blocked: readonly Rect[], bendCost: number): { path: Point[]; cost: number } | null {
  const xs = [...new Set([from[0], to[0], ...blocked.flatMap(r => [r.x, r.x + r.width])])].sort((a, b) => a - b);
  const ys = [...new Set([from[1], to[1], ...blocked.flatMap(r => [r.y, r.y + r.height])])].sort((a, b) => a - b);
  if (xs.length * ys.length > MAX_NODES) return null;
  const nx = xs.length;
  const ny = ys.length;
  const inside = (x: number, y: number): boolean => blocked.some(r => x > r.x && x < r.x + r.width && y > r.y && y < r.y + r.height);
  const free = new Uint8Array(nx * ny);
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) free[i * ny + j] = inside(xs[i]!, ys[j]!) ? 0 : 1;

  const start = xs.indexOf(from[0]) * ny + ys.indexOf(from[1]);
  const goal = xs.indexOf(to[0]) * ny + ys.indexOf(to[1]);
  if (!free[start] || !free[goal]) return null;

  // State: node * 5 + the direction it was reached by (4 = none yet).
  const best = new Float64Array(nx * ny * 5).fill(Infinity);
  const before = new Int32Array(nx * ny * 5).fill(-1);
  const heap = new Heap();
  const heuristic = (node: number): number => Math.abs(xs[(node / ny) | 0]! - to[0]) + Math.abs(ys[node % ny]! - to[1]);
  const first = start * 5 + 4;
  best[first] = 0;
  heap.push(heuristic(start), first);

  while (heap.size > 0) {
    const [, state] = heap.pop();
    const node = (state / 5) | 0;
    const dir = state % 5;
    const cost = best[state]!;
    if (node === goal) {
      const path: Point[] = [];
      for (let st = state; st !== -1; st = before[st]!) {
        const n = (st / 5) | 0;
        path.push([xs[(n / ny) | 0]!, ys[n % ny]!]);
      }
      return { path: path.reverse(), cost };
    }
    const [i, j] = [(node / ny) | 0, node % ny];
    for (let d = 0; d < 4; d++) {
      const [ni, nj] = [i + DIRECTION[d]![0], j + DIRECTION[d]![1]];
      if (ni < 0 || nj < 0 || ni >= nx || nj >= ny || !free[ni * ny + nj]) continue;
      const [x0, y0, x1, y1] = [xs[i]!, ys[j]!, xs[ni]!, ys[nj]!];
      if (inside((x0 + x1) / 2, (y0 + y1) / 2)) continue;
      const next = (ni * ny + nj) * 5 + d;
      const total = cost + Math.abs(x1 - x0) + Math.abs(y1 - y0) + (dir !== 4 && dir !== d ? bendCost : 0);
      if (total < best[next]!) {
        best[next] = total;
        before[next] = state;
        heap.push(total + heuristic(ni * ny + nj), next);
      }
    }
  }
  return null;
}

const simplify = (points: Point[]): Point[] => {
  const out: Point[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && last[0] === p[0] && last[1] === p[1]) continue;
    const before = out[out.length - 2];
    if (before && last && ((before[0] === last[0] && last[0] === p[0]) || (before[1] === last[1] && last[1] === p[1]))) out[out.length - 1] = p;
    else out.push(p);
  }
  return out;
};

// Whether a path passes through the inside of a rectangle (touching its edge is allowed).
const crossesInterior = (path: readonly Point[], r: Rect): boolean => path.slice(1).some((p, i) => {
  const a = path[i]!;
  return Math.max(a[0], p[0]) > r.x && Math.min(a[0], p[0]) < r.x + r.width && Math.max(a[1], p[1]) > r.y && Math.min(a[1], p[1]) < r.y + r.height;
});
const clear = (path: readonly Point[], rects: readonly Rect[]): boolean => !rects.some(r => crossesInterior(path, r));

const bends = (points: readonly Point[]): number => Math.max(0, points.length - 2);
const length = (points: readonly Point[]): number => points.slice(1).reduce((sum, p, i) => sum + Math.abs(p[0] - points[i]![0]) + Math.abs(p[1] - points[i]![1]), 0);

/**
 * A right-angled path from one shape to another that keeps clear of the other shapes. The ends sit `gap` outside the
 * shapes' sides, which are chosen to give the cheapest path. Returns null when there is none (the shapes are walled in
 * or the canvas is too large to search); the caller then keeps a straight arrow.
 *
 * `obstacles` are the shapes in the way. One that contains either end is a backdrop, not an obstacle, and is ignored.
 */
export function routeOrthogonal(from: Rect, to: Rect, obstacles: readonly Rect[], options: RouteOptions = {}): Point[] | null {
  const { margin = 16, gap = 8, bendCost = 30, fromSides = ALL_SIDES, toSides = ALL_SIDES, fromRound = false, toRound = false } = options;
  const solid = obstacles.filter(o => !contains(o, from) && !contains(o, to));
  // The last stretch before a shape is straight and long enough to carry an arrowhead; between shapes close together
  // it is as short as the margin allows.
  const settings = { margin, gap, bendCost, fromSides, toSides, fromRound, toRound };
  return bestRoute(from, to, solid, 30, settings) ?? bestRoute(from, to, solid, margin, settings);
}

// Leaving a shape on the side that faces the other, and arriving on the side that faces back, reads as a flow; any other
// pair costs this much extra, so it is chosen only when it is clearly shorter.
const SIDE_PENALTY = 40;
const ALL_SIDES: readonly Side[] = [0, 1, 2, 3];
const SIDES_OF_A_ROW: readonly Side[] = [1, 3];
function facingSides(from: Rect, to: Rect): [Side, Side] {
  const [dx, dy] = [to.x + to.width / 2 - (from.x + from.width / 2), to.y + to.height / 2 - (from.y + from.height / 2)];
  const out: Side = Math.abs(dy) >= Math.abs(dx) ? (dy >= 0 ? 2 : 0) : (dx >= 0 ? 1 : 3);
  return [out, ((out + 2) % 4) as Side];
}

function bestRoute(from: Rect, to: Rect, solid: readonly Rect[], stub: number, { margin, gap, bendCost, fromSides, toSides, fromRound, toRound }: Required<RouteOptions>): Point[] | null {
  const everything = [from, to, ...solid];
  const [facingOut, facingIn] = facingSides(from, to);
  const grown = (r: Rect): Rect => ({ x: r.x - margin, y: r.y - margin, width: r.width + 2 * margin, height: r.height + 2 * margin });

  // Every side pair, cheapest possible first: a pair can cost no less than the distance between its two ends, so the
  // search stops as soon as that exceeds the best path found (usually after the first one or two).
  const pairs = fromSides.flatMap(a => toSides.map(b => {
    const [pa, pb] = [port(from, a, to, fromRound, toRound), port(to, b, from, toRound, fromRound)];
    const p0: Point = [pa[0] + DIRECTION[a]![0] * gap, pa[1] + DIRECTION[a]![1] * gap];
    const p3: Point = [pb[0] + DIRECTION[b]![0] * gap, pb[1] + DIRECTION[b]![1] * gap];
    const s0: Point = [p0[0] + DIRECTION[a]![0] * stub, p0[1] + DIRECTION[a]![1] * stub];
    const s1: Point = [p3[0] + DIRECTION[b]![0] * stub, p3[1] + DIRECTION[b]![1] * stub];
    return { p0, p3, s0, s1, penalty: (a === facingOut ? 0 : SIDE_PENALTY) + (b === facingIn ? 0 : SIDE_PENALTY), lower: Math.abs(p3[0] - p0[0]) + Math.abs(p3[1] - p0[1]) };
  })).sort((x, y) => x.lower - y.lower);

  const best: { path: Point[] | null; cost: number } = { path: null, cost: Infinity };
  // A candidate is kept when it keeps clear of every shape, and of the two it joins, and is cheaper than the best so far.
  const consider = (path: Point[], penalty: number): boolean => {
    if (!clear(path, solid) || crossesInterior(path, from) || crossesInterior(path, to)) return false;
    const cost = length(path) + bendCost * bends(path) + penalty;
    if (cost < best.cost) Object.assign(best, { path, cost });
    return true;
  };

  for (const { p0, p3, s0, s1, lower, penalty } of pairs) {
    if (lower >= best.cost) break;
    // Often the two ends line up, and no search is needed.
    if ((s0[0] === s1[0] || s0[1] === s1[1]) && consider(simplify([p0, s0, s1, p3]), penalty)) continue;
    const region = { x: Math.min(s0[0], s1[0]), y: Math.min(s0[1], s1[1]), width: Math.abs(s1[0] - s0[0]), height: Math.abs(s1[1] - s0[1]) };
    // A path found among the nearby shapes may still run past one left out, so it is checked against all of them.
    for (const among of [everything.filter(o => touches(region, o, REACH)), everything]) {
      const found = shortestPath(s0, s1, among.map(grown), bendCost);
      if (found && consider(simplify([p0, ...found.path, p3]), penalty)) break;
    }
  }
  return best.path;
}

const NOT_OBSTACLES = new Set(['arrow', 'line', 'freedraw', 'frame', 'magicframe']);
const SHAPE_TYPES = new Set(['rectangle', 'diamond', 'ellipse']);

const rectOf = (e: ServerElement): Rect => ({ x: e.x, y: e.y, width: e.width ?? 0, height: e.height ?? 0 });

// Puts an arrow on a path given in canvas coordinates: its position is the first point, the points are relative to it.
function setPath(arrow: ServerElement, path: readonly Point[]): void {
  const [x, y] = path[0]!;
  const points = path.map(([px, py]): Point => [px - x, py - y]);
  const [xs, ys] = [points.map(p => p[0]), points.map(p => p[1])];
  Object.assign(arrow, { x, y, points, width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) });
}

const LOOP = 28;

// The corners an arrow from a shape to itself can loop over: the first with the fewest arrows passing it, and the fewest
// shapes joined to this one lying that way, since their arrows will.
const CORNERS = [[1, -1], [-1, -1], [1, 1], [-1, 1]] as const;

function loopPath(shape: Rect, others: readonly ServerElement[], neighbours: readonly Rect[]): Point[] {
  const { x, y, width, height } = shape;
  const paths = CORNERS.map(([right, down]): Point[] => {
    const [side, edge] = [right > 0 ? x + width : x, down > 0 ? y + height : y];
    const [from, out] = [side - right * Math.min(36, width / 3), side + right * LOOP];
    const [over, back] = [edge + down * LOOP, edge - down * Math.min(24, height / 2)];
    return [[from, edge], [from, over], [out, over], [out, back], [side, back]];
  });
  const busy = (path: Point[]): number => {
    const [xs, ys] = [path.map(p => p[0]), path.map(p => p[1])];
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return others.filter(arrow => {
      const points = absolutePath(arrow);
      return points.slice(1).some((b, i) => Math.max(points[i]![0], b[0]) >= x0 && Math.min(points[i]![0], b[0]) <= x1 && Math.max(points[i]![1], b[1]) >= y0 && Math.min(points[i]![1], b[1]) <= y1);
    }).length;
  };
  const centre = (r: Rect): Point => [r.x + r.width / 2, r.y + r.height / 2];
  const [mx, my] = centre(shape);
  const used = paths.map((path, i) => busy(path) + neighbours.map(centre).filter(([nx, ny]) => (nx - mx) * CORNERS[i]![0] > 0 && (ny - my) * CORNERS[i]![1] > 0).length);
  return paths[used.indexOf(Math.min(...used))]!;
}

// The room a loop already drawn takes outside its shape, as the two strips of it.
function loopBoxes(arrow: ServerElement): Rect[] {
  const path = absolutePath(arrow);
  if (path.length !== 5) return [];
  const strip = (points: Point[]): Rect => {
    const [xs, ys] = [points.map(p => p[0]), points.map(p => p[1])];
    return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  };
  return [strip(path.slice(0, 3)), strip(path.slice(2))];
}

/**
 * Puts a right-angled, obstacle-avoiding path on an arrow between two shapes: its position, points and size. Everything
 * else on the canvas that is a shape, free text or an image is in the way, except the arrow's own ends and text labels
 * (which sit inside their shapes). Returns false, leaving the arrow alone, when there is no route.
 */
export function routeArrowAround(arrow: ServerElement, start: ServerElement, end: ServerElement, elements: Iterable<ServerElement>): boolean {
  const all = [...elements];
  const arrows = all.filter(e => e.type === 'arrow' && !e.isDeleted && e.id !== arrow.id);
  if (start.id === end.id) {
    const byId = new Map(all.map(e => [e.id, e]));
    const neighbours = arrows.flatMap(a => {
      const [from, to] = arrowEnds(a);
      const other = from === start.id ? to : to === start.id ? from : undefined;
      const shape = other && other !== start.id ? byId.get(other) : undefined;
      return shape ? [rectOf(shape)] : [];
    });
    setPath(arrow, loopPath(rectOf(start), arrows, neighbours));
    return true;
  }
  const [startBox, endBox] = [rectOf(start), rectOf(end)];
  // A zone behind the ends (it contains one of them) is a backdrop; the text written inside it, such as its title, is
  // annotation, not something to route round.
  const zones = all.filter(e => SHAPE_TYPES.has(e.type) && e.id !== start.id && e.id !== end.id && (contains(rectOf(e), startBox) || contains(rectOf(e), endBox))).map(rectOf);
  const obstacles: Rect[] = [];
  for (const e of all) {
    // A lane is background: a flow runs across the ones between its two ends.
    if (e.isDeleted || NOT_OBSTACLES.has(e.type) || e.customData?.intent?.lane || e.id === start.id || e.id === end.id || e.id === arrow.id) continue;
    if (e.type === 'text' && (e.containerId || zones.some(z => contains(z, rectOf(e))))) continue;
    const box = rectOf(e);
    // Whatever lies inside an end shape (a card's header and text, a label) is part of it: the path stops at its outline.
    if (contains(rectOf(start), box) || contains(rectOf(end), box)) continue;
    obstacles.push(box);
  }
  const sidesOf = (e: ServerElement): readonly Side[] => (e.customData?.intent?.part === 'row' ? SIDES_OF_A_ROW : ALL_SIDES);
  const round = (e: ServerElement): boolean => e.type === 'diamond' || e.type === 'ellipse';
  const options = { fromSides: sidesOf(start), toSides: sidesOf(end), fromRound: round(start), toRound: round(end) };
  const loops = arrows.filter(a => { const [from, to] = arrowEnds(a); return !!from && from === to; }).flatMap(loopBoxes);
  // A UML subtype below its supertype points up into its underside, when there is a way.
  const upward = (arrow as { endArrowhead?: string }).endArrowhead === 'triangle_outline' && endBox.y + endBox.height < startBox.y;
  let path = (upward ? routeOrthogonal(startBox, endBox, [...obstacles, ...loops], { ...options, fromSides: [0], toSides: [2] }) : null)
    ?? (loops.length ? routeOrthogonal(startBox, endBox, [...obstacles, ...loops], options) : null)
    ?? routeOrthogonal(startBox, endBox, obstacles, options);
  // A zone's title behind the ends is stepped round when that costs no more than one jog.
  const titles = all.filter(e => e.type === 'text' && !e.isDeleted && e.customData?.intent?.part === 'label').map(rectOf);
  const found = path;
  if (found && titles.some(t => found.slice(1).some((p, i) => segmentCrosses(found[i]!, p, { x: t.x, y: t.y, w: t.width, h: t.height })))) {
    const clearer = routeOrthogonal(startBox, endBox, [...obstacles, ...loops, ...titles], options);
    if (clearer && clearer.length <= found.length + 2) path = clearer;
  }
  if (!path) return false;
  setPath(arrow, path);
  return true;
}

// Arrows that end at the same place run side by side over the last stretch. Their shared middle runs are fanned out so each
// can be told from the others; the first and last runs, which touch the shapes, stay where they are.
const SPREAD_GAP = 10;
// The margin the router keeps clear of shapes: runs this close are fanned together, and none is moved further.
const SPREAD_REACH = 16;
const SPREAD_MIN_OVERLAP = 8;
const SPREAD_MIN_RUN = 6;

// `stubs` are the two places where the path turns off the run: how far along it, and the coordinate across it that the next
// run goes to. They decide in which order a fan is laid out without crossing.
interface Run { arrow: number; at: number; lo: number; hi: number; vertical: boolean; from: number; stubs: Array<{ at: number; to: number }> }

// How many times the stubs of the runs of a fan, laid left to right (or top to bottom) in this order, cross the other runs.
function crossings(order: readonly Run[]): number {
  let count = 0;
  order.forEach((a, i) => order.slice(i + 1).forEach(b => {
    count += a.stubs.filter(stub => stub.to > a.at && stub.at >= b.lo && stub.at <= b.hi).length;
    count += b.stubs.filter(stub => stub.to < b.at && stub.at >= a.lo && stub.at <= a.hi).length;
  }));
  return count;
}

function* permutations<T>(items: readonly T[]): Generator<T[]> {
  if (items.length <= 1) { yield [...items]; return; }
  for (let i = 0; i < items.length; i++) for (const rest of permutations([...items.slice(0, i), ...items.slice(i + 1)])) yield [items[i]!, ...rest];
}

// Breaks ties between orders with as few crossings, and orders fans too large to search: neighbours mostly on one side of a run.
const bias = (run: Run): number => run.stubs[0]!.to + run.stubs[1]!.to - 2 * run.at;

// The order with the fewest crossings, the first of them when several tie. A larger fan keeps the order it came in.
const MAX_FAN_TO_ORDER = 6;
function ordered(fan: Run[]): Run[] {
  if (fan.length > MAX_FAN_TO_ORDER) return fan;
  let best = fan;
  let fewest = Infinity;
  for (const order of permutations(fan)) {
    const count = crossings(order);
    if (count < fewest) { best = order; fewest = count; }
  }
  return best;
}

const absolutePath = (arrow: ServerElement): Point[] => ((arrow.points ?? []) as Point[]).map(([px, py]): Point => [arrow.x + px, arrow.y + py]);

// Arrows that meet one side of a box at one point, arriving or leaving, share the stretch there. Each gets its own place along the
// side, in the order its path comes from so none cross; a round shape and a side too short for the arrows are left as they are.
const END_GAP = 14;
const END_MARGIN = 10;
const END_NEAR = 12;

// Arrows meet a side at the same distance from it, give or take a rounded coordinate.
const END_DEPTH = 2;

interface End { arrow: ServerElement; shape: ServerElement; vertical: boolean; across: number; along: number; toward: number; first: boolean }

function spreadEnds(arrows: readonly ServerElement[], shapes: ReadonlyMap<string, ServerElement>): void {
  const groups = new Map<string, End[]>();
  // One path per arrow, replaced as its ends are placed: an arrow can end in two fans.
  const paths = new Map(arrows.map(arrow => [arrow, absolutePath(arrow)]));
  for (const [arrow, path] of paths) {
    if (path.length < 2) continue;
    const ends = arrowEnds(arrow);
    for (const first of [true, false]) {
      const shape = shapes.get((first ? ends[0] : ends[1]) ?? '');
      // A straight arrow has no bend to say where it comes from: it holds the place it has.
      const [at, next, further] = first ? [path[0]!, path[1]!, path[2] ?? path[0]!] : [path.at(-1)!, path.at(-2)!, path.at(-3) ?? path.at(-1)!];
      if (!shape || shape.type === 'diamond' || shape.type === 'ellipse' || (at[0] !== next[0] && at[1] !== next[1])) continue;
      const vertical = at[0] === next[0];
      const [across, along] = vertical ? [at[0], at[1]] : [at[1], at[0]];
      const key = `${shape.id}|${vertical}`;
      if (!groups.has(key)) groups.set(key, []);
      // Where the arrow is going, across the side: the end that goes furthest one way takes the place furthest that way.
      const other = shapes.get((first ? ends[1] : ends[0]) ?? '');
      const toward = other ? (vertical ? other.x + (other.width ?? 0) / 2 : other.y + (other.height ?? 0) / 2) : vertical ? further[0] : further[1];
      groups.get(key)!.push({ arrow, shape, vertical, across, along, toward, first });
    }
  }
  // Ends on one side of a shape that lie within a few px of each other are one fan, though the router put them at slightly
  // different places: left apart, a straight arrow and a bent one that meet there would cross.
  const clusters = (ends: End[], at: (end: End) => number, reach: number): End[][] => {
    const out: End[][] = [];
    for (const end of [...ends].sort((a, b) => at(a) - at(b))) {
      const last = out.at(-1);
      if (last && at(end) - at(last.at(-1)!) <= reach) last.push(end);
      else out.push([end]);
    }
    return out;
  };
  const fans = [...groups.values()].flatMap(group => clusters(group, end => end.along, END_DEPTH).flatMap(level => clusters(level, end => end.across, END_NEAR)));
  for (const fan of fans) {
    if (fan.length < 2) continue;
    const { shape, vertical } = fan[0]!;
    const across = fan.reduce((sum, end) => sum + end.across, 0) / fan.length;
    const [lo, hi] = vertical ? [shape.x, shape.x + (shape.width ?? 0)] : [shape.y, shape.y + (shape.height ?? 0)];
    const gap = Math.min(END_GAP, (hi - lo - 2 * END_MARGIN) / (fan.length - 1));
    if (gap < SPREAD_MIN_RUN) continue;
    // A straight arrow moves as a whole, so it can only move as far as the shape at its other end reaches.
    const reach = (end: End, target: number): boolean => {
      if (paths.get(end.arrow)!.length !== 2) return true;
      const far = shapes.get((end.first ? arrowEnds(end.arrow)[1] : arrowEnds(end.arrow)[0]) ?? '');
      if (!far) return false;
      const [farLo, farHi] = vertical ? [far.x, far.x + (far.width ?? 0)] : [far.y, far.y + (far.height ?? 0)];
      return target >= farLo + 4 && target <= farHi - 4;
    };
    const clamp = (target: number): number => Math.max(lo + END_MARGIN, Math.min(hi - END_MARGIN, target));
    // Read now, not when the ends were collected: placing the fan at an arrow's other end can have moved its path.
    // Which way the path comes from along the side (-1 before it, 1 after it, 0 straight in), and how far out its last bend is.
    const keys = new Map(fan.map(end => {
      const path = paths.get(end.arrow)!;
      const [at, next, further] = end.first ? [path[0]!, path[1]!, path[2] ?? path[0]!] : [path.at(-1)!, path.at(-2)!, path.at(-3) ?? path.at(-1)!];
      const axis = end.vertical ? 0 : 1;
      return [end, { from: further[axis], side: Math.sign(further[axis] - at[axis]), bend: Math.abs(next[1 - axis]! - at[1 - axis]!) }];
    }));
    const key = (end: End) => keys.get(end)!;
    // Arrows that come from before the side take the places nearest its start, the inner bend first, so each outer one runs round
    // the inner; those from after take the later places, the outer bend first. Otherwise two bends cross.
    const sorted = fan.sort((a, b) => key(a).side - key(b).side || (key(a).side > 0 ? key(b).bend - key(a).bend : key(a).bend - key(b).bend) || key(a).from - key(b).from || a.toward - b.toward);
    const targets = new Map<End, number>(sorted.map((end, i) => [end, clamp(across + (i - (fan.length - 1) / 2) * gap)]));
    const stuck = sorted.filter(end => !reach(end, targets.get(end)!));
    if (stuck.length) {
      // What cannot move stays; the others take the places on the side they come from, nearest the stuck one first.
      const fixed = stuck[0]!.across;
      stuck.forEach(end => targets.set(end, end.across));
      const [before, after] = [sorted.filter(end => !stuck.includes(end) && key(end).from < fixed).reverse(), sorted.filter(end => !stuck.includes(end) && key(end).from >= fixed)];
      // Close to the edge of the side if need be: a place nearer the stuck arrow than the margin still beats crossing it.
      const close = (target: number): number => Math.max(lo + 4, Math.min(hi - 4, target));
      before.forEach((end, j) => targets.set(end, close(fixed - (j + 1) * gap)));
      after.forEach((end, j) => targets.set(end, close(fixed + (j + 1) * gap)));
    }
    sorted.forEach(end => {
      const path = paths.get(end.arrow)!;
      const moved = path.map((point): Point => [...point]);
      const [k0, k1] = end.first ? [0, 1] : [moved.length - 1, moved.length - 2];
      for (const k of [k0, k1]) moved[k]![vertical ? 0 : 1] = targets.get(end)!;
      if (keepsShape(path, moved)) { setPath(end.arrow, moved); paths.set(end.arrow, moved); }
    });
  }
}

/** Moves apart the arrows that lie on one another, for arrows routed in the same call: the ends that meet a side at one point, and the middle runs. */
export function spreadParallel(routed: readonly ServerElement[], shapes: ReadonlyMap<string, ServerElement>): void {
  // A trunk is arrows that leave a shape together and branch off later: they are meant to lie on one another.
  const arrows = routed.filter(arrow => !arrow.customData?.trunk);
  spreadEnds(arrows, shapes);
  const paths = arrows.map(arrow => absolutePath(arrow));
  const runs: Run[] = [];
  paths.forEach((path, arrow) => {
    for (let k = 1; k < path.length - 2; k++) {
      const [a, b] = [path[k]!, path[k + 1]!];
      const [before, after] = [path[k - 1]!, path[k + 2]!];
      if (a[0] === b[0]) runs.push({ arrow, at: a[0], lo: Math.min(a[1], b[1]), hi: Math.max(a[1], b[1]), vertical: true, from: k, stubs: [{ at: a[1], to: before[0] }, { at: b[1], to: after[0] }] });
      else if (a[1] === b[1]) runs.push({ arrow, at: a[1], lo: Math.min(a[0], b[0]), hi: Math.max(a[0], b[0]), vertical: false, from: k, stubs: [{ at: a[0], to: before[1] }, { at: b[0], to: after[1] }] });
    }
  });

  // Runs of different arrows on or beside one line, overlapping, form a group; a run that overlaps one of a group joins it.
  const parent = runs.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)));
  for (let i = 0; i < runs.length; i++) {
    for (let j = i + 1; j < runs.length; j++) {
      const [a, b] = [runs[i]!, runs[j]!];
      if (a.arrow !== b.arrow && a.vertical === b.vertical && Math.abs(a.at - b.at) <= SPREAD_REACH && Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo) >= SPREAD_MIN_OVERLAP) parent[root(j)] = root(i);
    }
  }
  const shift = paths.map(path => path.map((): Point => [0, 0]));
  const members = new Map<number, Run[]>();
  runs.forEach((run, i) => {
    const at = root(i);
    if (!members.has(at)) members.set(at, []);
    members.get(at)!.push(run);
  });
  for (const fan of members.values()) {
    const [lo, hi] = [Math.min(...fan.map(run => run.at)), Math.max(...fan.map(run => run.at))];
    // Runs that only chain from one to the next, ending up more than the margin apart, are not stacked: leave them be.
    if (fan.length < 2 || hi - lo > SPREAD_REACH) continue;
    // Evenly about the middle of where they were, SPREAD_GAP apart when there is room.
    const half = Math.max((hi - lo) / 2, Math.min(SPREAD_REACH, ((fan.length - 1) * SPREAD_GAP) / 2));
    ordered(fan.sort((a, b) => bias(a) - bias(b) || a.arrow - b.arrow)).forEach((run, i) => {
      const target = (lo + hi) / 2 + (i / (fan.length - 1) - 0.5) * 2 * half;
      // No run moves further than the margin the router keeps between a path and a shape.
      const move = Math.max(-SPREAD_REACH, Math.min(SPREAD_REACH, target - run.at));
      for (const point of [run.from, run.from + 1]) shift[run.arrow]![point]![run.vertical ? 0 : 1] += move;
    });
  }

  arrows.forEach((arrow, i) => {
    if (!shift[i]!.some(([dx, dy]) => dx !== 0 || dy !== 0)) return;
    const moved = paths[i]!.map(([x, y], k): Point => [x + shift[i]![k]![0], y + shift[i]![k]![1]]);
    if (keepsShape(paths[i]!, moved)) setPath(arrow, moved);
  });
  clearLabels(routed, shapes);
}

// The editor puts a label on the middle of its arrow, where another arrow, a label or a shape may already be. A run of one of
// the arrows involved is then slid sideways, by the least that leaves fewer such clashes; an end stays on its side of the shape.
const LABEL_STEPS = [8, 16, 24, 32, 40, 48, 64].flatMap(step => [step, -step]);
const LABEL_PASSES = 3;
// What a slid run does not newly come within of a shape, and what the run at an end keeps for its arrowhead.
const LABEL_CLEARANCE = 8;
const LABEL_END_RUN = 16;
// Two runs this close that overlap read as one line.
const SAME_LINE = 6;

interface Drawn { path: Point[]; size: { w: number; h: number } | null }

const labelAt = ({ path, size }: Drawn): Box | null => {
  if (!size) return null;
  const [x, y] = labelAnchor(path);
  return lettersOf({ x: x - size.w / 2, y: y - size.h / 2, w: size.w, h: size.h });
};
const through = (path: readonly Point[], box: Box): boolean => path.slice(1).some((p, i) => segmentCrosses(path[i]!, p, box));
const meets = (a: Box, b: Box): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

// What one arrow and its label run into, and what of that is another arrow's doing.
function clashes(one: Drawn, others: readonly Drawn[], solid: readonly Box[]): number {
  const box = labelAt(one);
  let count = box ? solid.filter(s => meets(box, s)).length : 0;
  for (const other of others) {
    const theirs = labelAt(other);
    if (box && through(other.path, box)) count++;
    if (theirs && through(one.path, theirs)) count++;
    if (box && theirs && meets(box, theirs)) count++;
  }
  return count;
}

// How many times a path crosses the others, or lies along one of them.
function tangles(path: readonly Point[], others: readonly Drawn[]): number {
  let count = 0;
  path.slice(1).forEach((b, i) => {
    const a = path[i]!;
    const axis = a[0] === b[0] ? 0 : 1;
    for (const { path: line } of others) {
      line.slice(1).forEach((d, k) => {
        const c = line[k]!;
        if (cross(a, b, c, d)) count++;
        else if (c[axis] === d[axis] && Math.abs(c[axis] - a[axis]) < SAME_LINE && Math.min(Math.max(a[1 - axis]!, b[1 - axis]!), Math.max(c[1 - axis]!, d[1 - axis]!)) - Math.max(Math.min(a[1 - axis]!, b[1 - axis]!), Math.min(c[1 - axis]!, d[1 - axis]!)) >= SPREAD_MIN_OVERLAP) count++;
      });
    }
  });
  return count;
}

const boxy = (e: ServerElement): boolean => e.type === 'rectangle' && !isShapeKind(String((e.customData?.intent as { kind?: string } | undefined)?.kind));

function clearLabels(movable: readonly ServerElement[], elements: ReadonlyMap<string, ServerElement>): void {
  const all = [...elements.values()].filter(e => !e.isDeleted);
  const bound = new Map(all.filter(e => e.type === 'text' && e.containerId).map(e => [e.containerId!, e]));
  const drawn = new Map(all.filter(e => e.type === 'arrow').map(e => {
    const path = pathOf(e);
    const drawing: Drawn = { path, size: path.length < 2 ? null : arrowLabel(e, bound.get(e.id)) };
    return [e.id, drawing] as const;
  }));
  if (![...drawn.values()].some(d => d.size)) return;
  const shapes = all.filter(e => SHAPE_TYPES.has(e.type) || e.type === 'image' || (e.type === 'text' && !e.containerId));
  const mine = new Map(movable.filter(a => drawn.has(a.id)).map(a => [a.id, a]));

  // Slides one run of one arrow when that leaves fewer clashes and no more crossings.
  const slide = (id: string): boolean => {
    const one = drawn.get(id)!;
    const others = [...drawn].filter(([other]) => other !== id).map(([, d]) => d);
    const ends = arrowEnds(mine.get(id)!).flatMap(end => (end && elements.has(end) ? [elements.get(end)!] : []));
    // A zone holding one of the arrow's own shapes is behind it; any other shape is in the way, whatever it holds.
    const solid = shapes.filter(s => !ends.some(end => end.id !== s.id && contains(rectOf(s), rectOf(end)))).map((s): Box => ({ x: s.x, y: s.y, w: s.width ?? 0, h: s.height ?? 0 }));
    const grown = solid.map(s => ({ x: s.x - LABEL_CLEARANCE, y: s.y - LABEL_CLEARANCE, w: s.w + 2 * LABEL_CLEARANCE, h: s.h + 2 * LABEL_CLEARANCE }));
    // Shape by shape: clearing one is no excuse for running into another.
    const barred = [...solid, ...grown].filter(box => !through(one.path, box));
    const [clashed, tangled] = [clashes(one, others, solid), tangles(one.path, others)];
    if (!clashed) return false;
    for (const step of LABEL_STEPS) {
      for (let k = 0; k < one.path.length - 1; k++) {
        // A run at an end takes the end with it, which stays on the side it leaves from. Only on a box: the outline of a
        // diamond, an ellipse or a drawn shape falls away from its box's side.
        const movedEnds = [0, 1].filter(i => k === (i ? one.path.length - 2 : 0));
        if (movedEnds.length && (ends.length !== 2 || movedEnds.some(i => !boxy(ends[i]!)))) continue;
        // The stretch a trunk shares stays together.
        if (mine.get(id)!.customData?.trunk && tangles(one.path.slice(k, k + 2), others)) continue;
        const axis = one.path[k]![0] === one.path[k + 1]![0] ? 0 : 1;
        const path = one.path.map((point): Point => [...point]);
        path[k]![axis] += step;
        path[k + 1]![axis] += step;
        const shortened = [[0, 1], [path.length - 2, path.length - 1]].some(([i, j]) => length([path[i!]!, path[j!]!]) < Math.min(LABEL_END_RUN, length([one.path[i!]!, one.path[j!]!])));
        const off = movedEnds.some(i => {
          const shape = ends[i]!;
          const [from, size] = axis === 0 ? [shape.x, shape.width ?? 0] : [shape.y, shape.height ?? 0];
          const at = path[k + i]![axis]!;
          return at < from + LABEL_CLEARANCE || at > from + size - LABEL_CLEARANCE;
        });
        if (off || shortened || !keepsShape(one.path, path) || barred.some(box => through(path, box)) || tangles(path, others) > tangled) continue;
        if (clashes({ ...one, path }, others, solid) >= clashed) continue;
        one.path = path;
        setPath(mine.get(id)!, path);
        return true;
      }
    }
    return false;
  };

  for (let pass = 0; pass < LABEL_PASSES; pass++) {
    let moved = false;
    for (const id of mine.keys()) moved = slide(id) || moved;
    if (!moved) return;
  }
}

// Moving a run shortens or lengthens the runs beside it: the path must keep every run pointing the way it did and long
// enough to see, or the arrowhead would turn or the path double back on itself.
function keepsShape(before: readonly Point[], after: readonly Point[]): boolean {
  return before.slice(1).every((point, k) => {
    const axis = before[k]![0] === point[0] ? 1 : 0;
    const [was, now] = [point[axis] - before[k]![axis], after[k + 1]![axis] - after[k]![axis]];
    return Math.sign(now) === Math.sign(was) && Math.abs(now) >= Math.min(Math.abs(was), SPREAD_MIN_RUN);
  });
}
