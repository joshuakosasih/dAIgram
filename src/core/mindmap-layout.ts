import type { ColorName, DiagramEdge, DiagramNode } from './diagram-layout.js';

/** The colours the branches of a mind map take in turn; the centre is orange. */
const BRANCH_COLORS: ColorName[] = ['blue', 'green', 'purple', 'cyan', 'red', 'gray'];
// A box is wider than it is tall, so the rings are ellipses.
const STRETCH = 1.6;
const CLEARANCE = 16;
const TRIES = 60;
/** With more leaves than this, and no other children, a branch gathers them round itself instead of spreading them on the next ring. */
const MAX_FAN = 4;
// The finest turn and step tried when placing the leaves round such a node.
const TURN = Math.PI / 90;
const STEP = 12;
// The two layers of a fan, as multiples of its radius.
const LAYERS = [1, 1.5];
// The least length of line to a leaf of a cluster, and the extra room between its leaves tried in turn.
const STALK = 40;
const GAPS = [0, 24, 56];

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

// The branches that bloom. Not the centre, which spreads all round already, and not a node with deeper children, whose lines
// would have to get out through its own petals.
function blooming(tree: Pick<MindTree, 'root' | 'children'>): Map<string, string[]> {
  return new Map([...tree.children].filter(([id, children]) => id !== tree.root && children.length > MAX_FAN && children.every(child => tree.children.get(child)!.length === 0)));
}

// A node with its many leaves round it, on every side but where its own line comes in. Places are from the node's own top left
// corner. A cluster is the tighter picture, but its late leaves can be boxed out by the need for a clear line, or end up far
// flung: the fan in two layers takes any number, so the smaller of the two is used.
function bloom(node: Size, leaves: readonly Size[], out: number, parent: { x: number; y: number }): Array<{ x: number; y: number }> {
  const middle: Box = { x: 0, y: 0, ...node };
  // Where the line from the centre arrives: no leaf may sit on it.
  const stem: Box = { width: 0, height: 0, ...parent };
  const grown = (box: Box, by: number): Box => ({ x: box.x - by, y: box.y - by, width: box.width + 2 * by, height: box.height + 2 * by });
  const at = (leaf: Size, distance: number, turn: number): Box => ({ ...leaf, x: node.width / 2 + distance * STRETCH * Math.cos(out + turn) - leaf.width / 2, y: node.height / 2 + distance * Math.sin(out + turn) - leaf.height / 2 });
  const fits = (box: Box, room: Box, placed: readonly Box[], gap: number): boolean =>
    !overlap(box, room) && !crosses(middle, stem, grown(box, CLEARANCE)) && placed.every(other => !overlap(box, grown(other, gap)) && !crosses(middle, box, other) && !crosses(middle, other, box));

  // Each leaf in the nearest free spot, straight outward first among equals; tried again with more room if one finds none.
  const turns = Array.from({ length: 2 * Math.round(Math.PI / TURN) }, (_, k) => TURN * Math.ceil(k / 2) * (k % 2 ? 1 : -1));
  const cluster = (gap: number): Box[] | undefined => {
    const placed: Box[] = [];
    const room = grown(middle, STALK - CLEARANCE);
    for (const leaf of leaves) {
      let found: Box | undefined;
      for (let distance = 100; !found && distance <= 900; distance += STEP) {
        const turn = turns.find(t => fits(at(leaf, distance, t), room, placed, gap));
        if (turn !== undefined) found = at(leaf, distance, turn);
      }
      if (!found) return undefined;
      placed.push(found);
    }
    return placed;
  };

  const fan = (radius: number, start: number): { placed: Box[]; spare: number } => {
    const placed: Box[] = [];
    let turn = start;
    for (const leaf of leaves) {
      search: for (; turn <= Math.PI; turn += TURN) {
        // The inner layer first, then the outer one, whose lines pass between the inner boxes.
        for (const layer of LAYERS) {
          const box = at(leaf, radius * layer, turn);
          if (fits(box, middle, placed, 0)) { placed.push(box); break search; }
        }
      }
    }
    return { placed, spare: Math.PI - turn };
  };
  let radius = 160;
  let fanned = fan(radius, -Math.PI);
  while (fanned.placed.length < leaves.length) fanned = fan(radius *= 1.08, -Math.PI);
  // What is left of the circle is shared between its two ends.
  const centred = fan(radius, -Math.PI + fanned.spare / 2);
  if (centred.placed.length === leaves.length) fanned = centred;

  const area = (boxes: readonly Box[]): number =>
    (Math.max(...boxes.map(b => b.x + b.width), node.width) - Math.min(...boxes.map(b => b.x), 0)) * (Math.max(...boxes.map(b => b.y + b.height), node.height) - Math.min(...boxes.map(b => b.y), 0));
  let tight: Box[] | undefined;
  for (const gap of GAPS) if ((tight = cluster(gap))) break;
  return tight && area(tight) <= area(fanned.placed) ? tight : fanned.placed;
}

/**
 * The centre in the middle and each level on a ring further out, a branch keeping to a slice of the circle as wide as its leaves.
 * The rings are pushed out until no box covers another and no branch line runs through one. Returns each node's top left corner, from 0,0.
 */
export function radialPositions(tree: Pick<MindTree, 'root' | 'children'>, sizes: ReadonlyMap<string, Size>): Map<string, { x: number; y: number }> {
  const blooms = blooming(tree);
  const plain = rings(tree, sizes, new Map());
  if (!blooms.size) return plain.at;
  // Several blooms can be in each other's way however far apart they are pushed: then the plain fans are the better map.
  const bloomed = rings(tree, sizes, blooms);
  return bloomed.clear && (!plain.clear || bloomed.area <= plain.area) ? bloomed.at : plain.at;
}

function rings(tree: Pick<MindTree, 'root' | 'children'>, sizes: ReadonlyMap<string, Size>, blooms: ReadonlyMap<string, string[]>): { at: Map<string, { x: number; y: number }>; clear: boolean; area: number } {
  const inBloom = new Set([...blooms.values()].flat());
  const fanned = (id: string): string[] => tree.children.get(id)!.filter(child => !inBloom.has(child));
  const weights = new Map<string, number>();
  const weigh = (id: string): number => {
    // A bloom is about as wide as three leaves, however many it has.
    const weight = blooms.has(id) ? 3 : Math.max(1, fanned(id).reduce((sum, child) => sum + weigh(child), 0));
    weights.set(id, weight);
    return weight;
  };
  weigh(tree.root);
  // Each node where it is drawn, and what it takes up: itself, or itself with its bloom.
  interface Laid { boxes: Map<string, Box>; taken: Map<string, Box[]> }
  // A node with a bloom that is in the way goes further out on its own, so the other branches stay short.
  const longer = new Map<string, number>();
  const bloomed = new Map<string, Array<{ x: number; y: number }>>();
  const lay = (step: number): Laid => {
    const boxes = new Map<string, Box>();
    const taken = new Map<string, Box[]>();
    const put = (id: string, radius: number, angle: number, parent?: Box): void => {
      const size = sizes.get(id)!;
      const box = { ...size, x: radius * STRETCH * Math.cos(angle) - size.width / 2, y: radius * Math.sin(angle) - size.height / 2 };
      boxes.set(id, box);
      const leaves = blooms.get(id);
      if (!leaves) { taken.set(id, [box]); return; }
      const petal = (at: { x: number; y: number }, i: number): Box => ({ ...sizes.get(leaves[i]!)!, x: box.x + at.x, y: box.y + at.y });
      // A bloom is kept as the rings grow, and made again only if the line from its parent has come to cross it.
      let petals = bloomed.get(id);
      if (!petals || petals.map(petal).some(leaf => crosses(parent!, box, leaf))) {
        petals = bloom(size, leaves.map(leaf => sizes.get(leaf)!), angle, { x: parent!.x + parent!.width / 2 - box.x, y: parent!.y + parent!.height / 2 - box.y });
        bloomed.set(id, petals);
      }
      petals.forEach((at, i) => boxes.set(leaves[i]!, petal(at, i)));
      taken.set(id, [box, ...leaves.map(leaf => boxes.get(leaf)!)]);
    };
    const spread = (id: string, depth: number, from: number, width: number): void => {
      const children = fanned(id);
      let at = from;
      children.forEach((child, i) => {
        const slice = width * weights.get(child)! / weights.get(id)!;
        // The centre's many leaves take two staggered rings instead of one very large one. Only there: further out, a leaf on the
        // far ring lines up behind its neighbour and no size of ring clears it.
        const out = id === tree.root && children.length > 4 && i % 2 === 1 && tree.children.get(child)!.length === 0 ? 0.5 : 0;
        put(child, (depth + out) * step + (longer.get(child) ?? 0), at + slice / 2, boxes.get(id)!);
        spread(child, depth + 1, at, slice);
        at += slice;
      });
    };
    put(tree.root, 0, 0);
    spread(tree.root, 1, -Math.PI / 2, 2 * Math.PI);
    return { boxes, taken };
  };
  // The clusters of the first box that covers another, or line that runs through one; none when the map is clear.
  const conflict = ({ boxes, taken }: Laid): string[] | undefined => {
    const all = [...taken];
    for (const [i, [a, ones]] of all.entries()) {
      for (const [b, others] of all.slice(i + 1)) if (ones.some(one => others.some(other => overlap(one, other)))) return [a, b];
    }
    for (const [parent, children] of tree.children) {
      for (const child of children) {
        const owner = inBloom.has(child) ? parent : child;
        const hit = all.find(([id, group]) => id !== owner && group.some(box => box !== boxes.get(parent) && crosses(boxes.get(parent)!, boxes.get(child)!, box)));
        if (hit) return [owner, hit[0]];
      }
    }
    return undefined;
  };
  let step = 140;
  let laid = lay(step);
  for (let i = 0; i < TRIES; i++) {
    const found = conflict(laid);
    if (!found) break;
    const crowded = found.filter(id => blooms.has(id));
    for (const id of crowded) longer.set(id, (longer.get(id) ?? 0) + 80);
    if (!crowded.length) step *= 1.12;
    laid = lay(step);
  }
  const { boxes } = laid;
  const [left, top] = [Math.min(...[...boxes.values()].map(b => b.x)), Math.min(...[...boxes.values()].map(b => b.y))];
  const [right, bottom] = [Math.max(...[...boxes.values()].map(b => b.x + b.width)), Math.max(...[...boxes.values()].map(b => b.y + b.height))];
  return {
    at: new Map([...boxes].map(([id, b]) => [id, { x: Math.round(b.x - left), y: Math.round(b.y - top) }])),
    clear: !conflict(laid),
    area: (right - left) * (bottom - top)
  };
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
      if (!obstacles.some(o => overlap(box, o)) && (distance > 900 || !shapes.some(s => (s.x !== parent.x || s.y !== parent.y) && crosses(parent, box, s)))) return { x: Math.round(box.x), y: Math.round(box.y) };
    }
  }
}
