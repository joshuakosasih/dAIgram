import type { ColorName, DiagramEdge, DiagramNode } from './diagram-layout.js';

/** The colours the branches of a mind map take in turn; the centre is orange. */
const BRANCH_COLORS: ColorName[] = ['blue', 'green', 'purple', 'cyan', 'red', 'gray'];
// A box is wider than it is tall, so the rings are ellipses.
const STRETCH = 1.6;
const CLEARANCE = 16;
const TRIES = 30;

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
  const colors = new Map<string, ColorName>([[root, 'orange']]);
  const queue = [root];
  for (let i = 0; i < queue.length; i++) {
    const from = queue[i]!;
    for (const edge of edges) {
      if (edge.from !== from || !children.has(edge.to) || colors.has(edge.to)) continue;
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
  return { root, children, branches, nodes: nodes.map(n => ({ ...n, color: n.color ?? colors.get(n.id)!, ...(n.id === root && !n.kind ? { kind: 'terminator' as const } : {}) })) };
}

interface Size { width: number; height: number }
interface Box extends Size { x: number; y: number }

const overlap = (a: Box, b: Box): boolean => a.x < b.x + b.width + CLEARANCE && b.x < a.x + a.width + CLEARANCE && a.y < b.y + b.height + CLEARANCE && b.y < a.y + a.height + CLEARANCE;

// Whether the straight line between the middles of two boxes runs through a third one (Liang-Barsky clipping).
function crosses(a: Box, b: Box, box: Box): boolean {
  const [x, y] = [a.x + a.width / 2, a.y + a.height / 2];
  const [dx, dy] = [b.x + b.width / 2 - x, b.y + b.height / 2 - y];
  let [from, to] = [0, 1];
  for (const [p, q] of [[-dx, x - box.x], [dx, box.x + box.width - x], [-dy, y - box.y], [dy, box.y + box.height - y]] as const) {
    if (p === 0) { if (q < 0) return false; } else if (p < 0) from = Math.max(from, q / p); else to = Math.min(to, q / p);
  }
  return from < to;
}

/**
 * The centre in the middle and each level on a ring further out, a branch keeping to a slice of the circle as wide as its leaves.
 * The rings are pushed out until no box covers another and no branch line runs through one. Returns each node's top left corner, from 0,0.
 */
export function radialPositions(tree: Pick<MindTree, 'root' | 'children'>, sizes: ReadonlyMap<string, Size>): Map<string, { x: number; y: number }> {
  const weights = new Map<string, number>();
  const weigh = (id: string): number => {
    const weight = Math.max(1, tree.children.get(id)!.reduce((sum, child) => sum + weigh(child), 0));
    weights.set(id, weight);
    return weight;
  };
  weigh(tree.root);
  const lay = (step: number): Map<string, Box> => {
    const boxes = new Map<string, Box>();
    const put = (id: string, radius: number, angle: number): void => {
      const size = sizes.get(id)!;
      boxes.set(id, { ...size, x: radius * STRETCH * Math.cos(angle) - size.width / 2, y: radius * Math.sin(angle) - size.height / 2 });
    };
    const spread = (id: string, depth: number, from: number, width: number): void => {
      const children = tree.children.get(id)!;
      let at = from;
      children.forEach((child, i) => {
        const slice = width * weights.get(child)! / weights.get(id)!;
        // Many leaves side by side take two staggered rings instead of one very large one.
        const out = children.length > 4 && i % 2 === 1 && tree.children.get(child)!.length === 0 ? 0.5 : 0;
        put(child, (depth + out) * step, at + slice / 2);
        spread(child, depth + 1, at, slice);
        at += slice;
      });
    };
    put(tree.root, 0, 0);
    spread(tree.root, 1, -Math.PI / 2, 2 * Math.PI);
    return boxes;
  };
  const clean = (boxes: Map<string, Box>): boolean => {
    const all = [...boxes];
    return all.every(([, a], i) => all.every(([, b], j) => j <= i || !overlap(a, b)))
      && [...tree.children].every(([parent, children]) => children.every(child => all.every(([id, box]) => id === parent || id === child || !crosses(boxes.get(parent)!, boxes.get(child)!, box))));
  };
  let step = 140;
  let boxes = lay(step);
  for (let i = 0; i < TRIES && !clean(boxes); i++) boxes = lay(step *= 1.12);
  const [left, top] = [Math.min(...[...boxes.values()].map(b => b.x)), Math.min(...[...boxes.values()].map(b => b.y))];
  return new Map([...boxes].map(([id, b]) => [id, { x: Math.round(b.x - left), y: Math.round(b.y - top) }]));
}

/** The next branch colour of a centre that already has `branches` branches. */
export const branchColor = (branches: number): ColorName => BRANCH_COLORS[branches % BRANCH_COLORS.length]!;

/**
 * A spot for a new node of a map already drawn: further from the centre than its parent, along the same spoke or as near it as
 * there is room, with a clear line from the parent. A branch of the centre itself takes any free angle.
 */
export function placeOutward(size: Size, centre: Box, parent: Box, obstacles: readonly Box[], shapes: readonly Box[]): { x: number; y: number } {
  const [cx, cy] = [centre.x + centre.width / 2, centre.y + centre.height / 2];
  const [px, py] = [parent.x + parent.width / 2, parent.y + parent.height / 2];
  const out = Math.atan2(py - cy, (px - cx) / STRETCH);
  const atCentre = Math.hypot(px - cx, py - cy) < 1;
  let box: Box = { ...size, x: parent.x + parent.width + 60, y: parent.y };
  for (let distance = 140; distance <= 900; distance += 60) {
    for (let k = 0; k <= 24; k++) {
      // 0, +15, -15, +30, ... degrees from the spoke.
      const turn = (Math.PI / 12) * Math.ceil(k / 2) * (k % 2 ? 1 : -1);
      if (!atCentre && Math.abs(turn) > Math.PI / 2) break;
      box = { ...size, x: px + distance * STRETCH * Math.cos(out + turn) - size.width / 2, y: py + distance * Math.sin(out + turn) - size.height / 2 };
      if (!obstacles.some(o => overlap(box, o)) && !shapes.some(s => s !== parent && crosses(parent, box, s))) return { x: Math.round(box.x), y: Math.round(box.y) };
    }
  }
  return { x: Math.round(box.x), y: Math.round(box.y) };
}
