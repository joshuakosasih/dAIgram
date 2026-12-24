import type { ColorName, DiagramEdge, DiagramNode } from './diagram-layout.js';

/** The colours the branches of a mind map take in turn; the centre is orange. */
const BRANCH_COLORS: ColorName[] = ['blue', 'green', 'purple', 'cyan', 'red', 'gray'];
// A box is wider than it is tall, and so is a screen: distances are longer across than down.
const STRETCH = 1.6;
const CLEARANCE = 16;
// The room kept between two subtrees, and the least length of arrow left showing between two boxes.
const GAP = 36;
const LINK = 90;
const PUSH = 14;
// Turning the whole map is tried only while that stays quick.
const TURN_UP_TO = 80;
// A node's children fan over the half turn away from its parent at most, and turn this much from one to the next at most.
const FAN = Math.PI;
const SPREAD = Math.PI / 4;
// Many leaves take turns at two or three distances, so their fan does not have to be huge.
const STAGGER_FROM = 6;
const LAYERED_FROM = 16;
const STAGGER = 0.5;

export interface MindTree {
  root: string;
  children: Map<string, string[]>;
  /** The node with the colour of its branch, unless it brought its own; the centre is drawn as an ellipse. */
  nodes: DiagramNode[];
  /** Edges from a node to its child, which are the branches; the others are drawn but do not place anything. */
  branches: Set<DiagramEdge>;
}

/** Reads the nodes and edges as a tree: the centre is the first node nothing points at, and a node hangs from the first edge into it. */
export function mindTree(nodes: readonly DiagramNode[], edges: readonly DiagramEdge[], warnings: string[]): MindTree {
  const targets = new Set(edges.map(e => e.to));
  const root = (nodes.find(n => !targets.has(n.id)) ?? nodes[0]!).id;
  const children = new Map<string, string[]>(nodes.map(n => [n.id, []]));
  const branches = new Set<DiagramEdge>();
  const colors = new Map<string, ColorName>([[root, nodes.find(n => n.id === root)!.color ?? 'orange']]);
  const queue = [root];
  for (let i = 0; i < queue.length; i++) {
    const from = queue[i]!;
    for (const edge of edges) {
      if (edge.from !== from || colors.has(edge.to)) continue;
      colors.set(edge.to, nodes.find(n => n.id === edge.to)!.color ?? (from === root ? BRANCH_COLORS[children.get(root)!.length % BRANCH_COLORS.length]! : colors.get(from)!));
      children.get(from)!.push(edge.to);
      branches.add(edge);
      queue.push(edge.to);
    }
  }
  for (const node of nodes) {
    if (colors.has(node.id)) continue;
    warnings.push(`"${node.id}" is not reached from the centre "${root}", so it hangs from the centre without a line`);
    colors.set(node.id, node.color ?? 'gray');
    children.get(root)!.push(node.id);
  }
  return { root, children, branches, nodes: nodes.map(n => ({ ...n, color: colors.get(n.id)!, ...(n.id === root && !n.kind ? { kind: 'terminator' as const } : {}) })) };
}

interface Size { width: number; height: number }
interface Box extends Size { x: number; y: number }

const overlap = (a: Box, b: Box): boolean => a.x < b.x + b.width + CLEARANCE && b.x < a.x + a.width + CLEARANCE && a.y < b.y + b.height + CLEARANCE && b.y < a.y + a.height + CLEARANCE;

/** Marks a shape as the centre or a node of a map, which is how update_diagram knows one. */
export function asMapNode<T extends { type: string }>(shape: T, part: 'root' | 'node'): T & { customData: object } {
  const data = (shape as { customData?: { intent?: object } }).customData;
  return { ...shape, customData: { ...data, intent: { ...data?.intent, mindmap: part } } };
}

/** A planned node: every outline of it dashed and nothing filled, the pieces that draw a cylinder or a cloud too. */
export const asPlanned = <T extends { type: string }>(part: T): T => (part.type === 'text' ? part : { ...part, strokeStyle: 'dashed', backgroundColor: 'transparent' });

// Whether the straight line between two points runs through a box grown by `by` (Liang-Barsky clipping).
function through([x1, y1, x2, y2]: Line, box: Box, by = 0): boolean {
  const [dx, dy] = [x2 - x1, y2 - y1];
  let [from, to] = [0, 1];
  for (const [p, q] of [[-dx, x1 - box.x + by], [dx, box.x + box.width + by - x1], [-dy, y1 - box.y + by], [dy, box.y + box.height + by - y1]] as const) {
    if (p === 0) { if (q < 0) return false; } else if (p < 0) from = Math.max(from, q / p); else to = Math.min(to, q / p);
  }
  return from < to;
}

type Line = [number, number, number, number];
const side = (ax: number, ay: number, bx: number, by: number, x: number, y: number): number => (bx - ax) * (y - ay) - (by - ay) * (x - ax);
const cut = ([a, b, c, d]: Line, [e, f, g, h]: Line): boolean => side(a, b, c, d, e, f) * side(a, b, c, d, g, h) < 0 && side(e, f, g, h, a, b) * side(e, f, g, h, c, d) < 0;

// A node with all that hangs from it, measured from the node's own middle.
interface Subtree { ids: string[]; boxes: Box[]; lines: Line[]; around: Box }

const bounds = (boxes: readonly Box[]): Box => {
  const [x, y] = [Math.min(...boxes.map(b => b.x)), Math.min(...boxes.map(b => b.y))];
  return { x, y, width: Math.max(...boxes.map(b => b.x + b.width)) - x, height: Math.max(...boxes.map(b => b.y + b.height)) - y };
};

// A subtree set down at a point, with the line that leads to it from its parent at 0,0.
function placed(tree: Subtree, x: number, y: number): Subtree {
  const boxes = tree.boxes.map(b => ({ ...b, x: b.x + x, y: b.y + y }));
  const lines = tree.lines.map(([a, b, c, d]): Line => [a + x, b + y, c + x, d + y]);
  lines.push([0, 0, x, y]);
  return { ids: tree.ids, boxes, lines, around: bounds(boxes) };
}

const apart = (a: Box, b: Box, gap: number): boolean => a.x >= b.x + b.width + gap || b.x >= a.x + a.width + gap || a.y >= b.y + b.height + gap || b.y >= a.y + a.height + gap;

// Whether a line of one subtree runs through a box of another.
const hits = (one: Subtree, other: Subtree): boolean => one.lines.some(line => through(line, other.around, CLEARANCE) && other.boxes.some(box => through(line, box, CLEARANCE)));

// Two subtrees of one parent, as placed: boxes too close, a line through a box, or two lines crossing.
function clash(a: Subtree, b: Subtree): boolean {
  if (!apart(a.around, b.around, GAP) && a.boxes.some(one => !apart(one, b.around, GAP) && b.boxes.some(other => !apart(one, other, GAP)))) return true;
  // The last line of each is the one from the parent they share, so those two always meet there.
  return hits(a, b) || hits(b, a) || a.lines.some((one, i) => b.lines.some((other, j) => (i < a.lines.length - 1 || j < b.lines.length - 1) && cut(one, other)));
}

// How far from a box's middle a line in this direction (a unit vector) leaves it.
const edgeAt = (size: Size, x: number, y: number): number => Math.min(size.width / 2 / Math.abs(x || 1e-9), size.height / 2 / Math.abs(y || 1e-9));

/**
 * The centre in the middle with its branches all round it, and every node's children fanned out on the side away from its
 * parent. Each child goes as near as it can without coming close to another subtree, so no lines cross. Returns each node's top
 * left corner, from 0,0.
 */
export function radialPositions(tree: Pick<MindTree, 'root' | 'children'>, sizes: ReadonlyMap<string, Size>): Map<string, { x: number; y: number }> {
  const leaves = new Map<string, number>();
  const count = (id: string): number => {
    const sum = Math.max(1, tree.children.get(id)!.reduce((total, child) => total + count(child), 0));
    leaves.set(id, sum);
    return sum;
  };
  count(tree.root);

  // `out` is the direction away from the parent, in the stretched plane; `turned` rotates the branches of the centre.
  const grow = (id: string, out: number | undefined, turned = 0): Subtree => {
    const size = sizes.get(id)!;
    const self: Box = { x: -size.width / 2, y: -size.height / 2, ...size };
    const children = tree.children.get(id)!;
    if (!children.length) return { ids: [id], boxes: [self], lines: [], around: self };

    // The centre gives each branch a slice of the circle by its leaves; any other node fans its children evenly by theirs.
    const weights = children.map(child => (out === undefined ? leaves.get(child)! + 2 : Math.sqrt(leaves.get(child)!)));
    const total = weights.reduce((a, b) => a + b, 0);
    const fan = out === undefined ? 2 * Math.PI : Math.min(FAN, SPREAD * (children.length - 1));
    let at = out === undefined ? -Math.PI / 2 + turned : out - fan / 2;
    const step = out === undefined ? 2 * Math.PI / total : children.length > 1 ? fan / (total - (weights[0]! + weights[children.length - 1]!) / 2) : 0;
    if (out !== undefined) at -= weights[0]! * step / 2;
    if (out !== undefined && children.length === 1) at = out;
    const flat = children.every(child => !tree.children.get(child)!.length);
    const arms = children.map((child, i) => {
      const angle = at + weights[i]! * step / 2;
      at += weights[i]! * step;
      const [ux, uy] = [STRETCH * Math.cos(angle), Math.sin(angle)];
      const length = Math.hypot(ux, uy);
      const [x, y] = [ux / length, uy / length];
      const grown = grow(child, angle);
      let least = edgeAt(size, x, y) + edgeAt(sizes.get(child)!, x, y) + LINK * (0.75 + length / 4);
      if (out !== undefined && flat && children.length > STAGGER_FROM) least *= 1 + STAGGER * (i % (children.length > LAYERED_FROM ? 3 : 2));
      return { grown, x, y, least, far: least };
    });

    // What no child may touch: the node itself, and the way in from its parent.
    const back: Line[] = [];
    if (out !== undefined) {
      const [bx, by] = [-STRETCH * Math.cos(out), -Math.sin(out)];
      // Longer than any arrow will be, so nothing of this subtree ends up across the real one.
      const reach = 1e6;
      back.push([0, 0, bx * reach, by * reach]);
    }
    const set = (i: number, far = arms[i]!.far): Subtree => placed(arms[i]!.grown, arms[i]!.x * far, arms[i]!.y * far);
    const blocked = (one: Subtree): boolean =>
      one.boxes.some(box => !apart(box, self, GAP) || back.some(line => through(line, box, CLEARANCE)))
      || one.lines.some((line, j) => (j < one.lines.length - 1 && through(line, self, CLEARANCE)) || back.some(other => cut(line, other)));

    const now = arms.map((_, i) => set(i));
    const stride = (far: number): number => Math.max(PUSH, far * 0.03);
    const moved = new Set(arms.keys());
    const push = (i: number): void => { arms[i]!.far += stride(arms[i]!.far); now[i] = set(i); moved.add(i); };
    // Only what has moved since it was last looked at is looked at again. The limit guards against a knot that never comes undone.
    for (let round = 0; moved.size && round < 500; round++) {
      const look = [...moved];
      moved.clear();
      for (const i of look) {
        if (blocked(now[i]!)) push(i);
        for (let j = 0; j < arms.length; j++) {
          if (j === i || !clash(now[i]!, now[j]!)) continue;
          // The one that is less far beyond its own least goes further, so the arrows stay of a length.
          push(arms[i]!.far / arms[i]!.least <= arms[j]!.far / arms[j]!.least ? i : j);
        }
      }
    }
    // Some went out to make room that others have since left.
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < arms.length; i++) {
        for (let far = arms[i]!.far - stride(arms[i]!.far); far >= arms[i]!.least; far -= stride(far)) {
          const nearer = set(i, far);
          if (blocked(nearer) || now.some((other, j) => j !== i && clash(nearer, other))) break;
          arms[i]!.far = far;
          now[i] = nearer;
        }
      }
    }
    const boxes = [self, ...now.flatMap(s => s.boxes)];
    return { ids: [id, ...now.flatMap(s => s.ids)], boxes, lines: now.flatMap(s => s.lines), around: bounds(boxes) };
  };

  // Which way the first branch points changes how the others pack: the map nearest a screen's shape and smallest is kept.
  const slice = 2 * Math.PI / Math.max(1, tree.children.get(tree.root)!.length);
  const score = ({ around, lines }: Subtree): number => {
    const wide = Math.max(around.width, around.height * 1.5) * Math.max(around.height, around.width / 1.8);
    return wide * (1 + lines.reduce((sum, [a, b, c, d]) => sum + Math.hypot(c - a, d - b), 0) / lines.length / 1000);
  };
  // One or two branches go right and left, not wherever packs smallest.
  const branches = tree.children.get(tree.root)!;
  const first = branches.length ? 2 * Math.PI * (leaves.get(branches[0]!)! + 2) / branches.reduce((sum, child) => sum + leaves.get(child)! + 2, 0) : 0;
  const tries = branches.length <= 2 ? [(Math.PI - first) / 2] : (sizes.size > TURN_UP_TO ? [0] : [0, 0.25, 0.5, 0.75]).map(part => part * slice);
  const best = tries.map(turned => grow(tree.root, undefined, turned)).reduce((a, b) => (score(b) < score(a) ? b : a));
  const all = bounds(best.boxes);
  return new Map(best.ids.map((id, i) => [id, { x: Math.round(best.boxes[i]!.x - all.x), y: Math.round(best.boxes[i]!.y - all.y) }]));
}

/** The next branch colour of a centre that already has `branches` branches. */
export const branchColor = (branches: number): ColorName => BRANCH_COLORS[branches % BRANCH_COLORS.length]!;

/**
 * A spot for a new node of a map already drawn: further from the centre than its parent, along the same spoke or as near it as
 * there is room, with a clear line from the parent. A branch of the centre itself takes any free angle.
 */
export function placeOutward(size: Size, centre: Box, parent: Box, obstacles: readonly Box[], shapes: readonly Box[], frame?: Box): { x: number; y: number } {
  const [cx, cy] = [centre.x + centre.width / 2, centre.y + centre.height / 2];
  const [px, py] = [parent.x + parent.width / 2, parent.y + parent.height / 2];
  const out = Math.atan2(py - cy, (px - cx) / STRETCH);
  const atCentre = Math.hypot(px - cx, py - cy) < 1;
  // Short of turning back through the parent's own line to the centre.
  const widest = atCentre ? Math.PI : (Math.PI * 5) / 6;
  // A clear line is wanted; past a reasonable distance, only that the node covers nothing, which far enough out always holds.
  for (let distance = 140; ; distance += 60) {
    for (let k = 0; k <= 24; k++) {
      // 0, +15, -15, +30, ... degrees from the spoke.
      const turn = (Math.PI / 12) * Math.ceil(k / 2) * (k % 2 ? 1 : -1);
      if (Math.abs(turn) > widest + 0.01) break;
      const box = { ...size, x: px + distance * STRETCH * Math.cos(out + turn) - size.width / 2, y: py + distance * Math.sin(out + turn) - size.height / 2 };
      // A frame clips what lies above or left of it, and only grows the other way.
      if (frame && (box.x < frame.x + CLEARANCE || box.y < frame.y + CLEARANCE)) continue;
      if (!obstacles.some(o => overlap(box, o)) && (distance > 900 || !shapes.some(s => (s.x !== parent.x || s.y !== parent.y) && through([px, py, box.x + box.width / 2, box.y + box.height / 2], s)))) return { x: Math.round(box.x), y: Math.round(box.y) };
    }
  }
}
