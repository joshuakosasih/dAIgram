import { norm } from './links.js';
import type { ExtractedDiagram, ExtractedNode } from './diagram-extract.js';

// Where a node added to a diagram that is already drawn should go. Nothing that is already there moves: the new node goes
// beside the one it connects to, in the direction the diagram flows, in the nearest spot that is free.

export interface Box { x: number; y: number; width: number; height: number }

/** A node the new one connects to, and whether the new node comes after it (an arrow from the anchor to the new node). */
export interface Anchor { box: Box; after: boolean }

/** How far a group reaches past the nodes it holds. */
export const GROUP_PAD = 24;
// A group's title takes this much of its height.
export const ZONE_TITLE = 44;
const GAP = 60;
// Shapes are kept this far apart, so an arrow can run between them.
const CLEARANCE = 30;
const TRIES = 30;
const SIDEWAYS = 8;

export const clear = (box: Box, obstacles: readonly Box[]): boolean =>
  obstacles.every(o => box.x + box.width + CLEARANCE <= o.x || o.x + o.width + CLEARANCE <= box.x || box.y + box.height + CLEARANCE <= o.y || o.y + o.height + CLEARANCE <= box.y);

export const meets = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** Where a shape was and where it is once it has grown or moved. */
export interface Changed { was: Box; box: Box }

/** Whether two shapes are now too close for an arrow to run between them, or one over the other, and were not before. */
export const crowding = (a: Changed, b: Changed): boolean => (!clear(a.box, [b.box]) && clear(a.was, [b.was])) || (meets(a.box, b.box) && !meets(a.was, b.was));

/** How far down each shape goes to stay clear of what grew above it: as far as the bottom of that one moved. */
export function pushedDown(shapes: readonly Changed[]): number[] {
  const shifts = shapes.map(() => 0);
  // Top to bottom, so whatever can push a shape has its own place already.
  const order = shapes.map((_, i) => i).sort((a, b) => shapes[a]!.was.y - shapes[b]!.was.y);
  for (const [at, i] of order.entries()) {
    const shape = shapes[i]!;
    for (const j of order.slice(0, at)) {
      const above = shapes[j]!;
      const now = { was: above.was, box: { ...above.box, y: above.box.y + shifts[j]! } };
      const lower = now.box.y + now.box.height - (above.was.y + above.was.height);
      if (lower > shifts[i]! && above.was.y + above.was.height <= shape.was.y + 1 && crowding(now, shape)) shifts[i] = lower;
    }
  }
  return shifts;
}

/** Whether a zone holds a shape: its centre is in it. */
export const centreIn = (shape: Box, zone: Box): boolean => {
  const [x, y] = [shape.x + shape.width / 2, shape.y + shape.height / 2];
  return x >= zone.x && x <= zone.x + zone.width && y >= zone.y && y <= zone.y + zone.height;
};

export const inside = (box: Box, within: Box): boolean =>
  box.x >= within.x && box.y >= within.y && box.x + box.width <= within.x + within.width && box.y + box.height <= within.y + within.height;

// The first free spot inside a zone, row by row from its top left corner under the title.
const insideZone = (size: { width: number; height: number }, within: Box, free: (box: Box) => boolean): { x: number; y: number } | undefined => {
  const [stepX, stepY] = [size.width + GAP / 2, size.height + GAP / 2];
  for (let y = within.y + ZONE_TITLE; y + size.height <= within.y + within.height; y += stepY) {
    for (let x = within.x + GROUP_PAD; x + size.width <= within.x + within.width; x += stepX) {
      if (free({ x, y, ...size })) return { x, y };
    }
  }
  return undefined;
};

// A free spot just outside a zone, under it and then to its right: stretching the zone to there passes over the least.
const besideZone = (size: { width: number; height: number }, within: Box, free: (box: Box) => boolean): { x: number; y: number } | undefined => {
  const [stepX, stepY] = [size.width + GAP / 2, size.height + GAP / 2];
  for (let row = 0; row < SIDEWAYS; row++) {
    const under = within.y + within.height + CLEARANCE + row * stepY;
    for (let x = within.x + GROUP_PAD; x < within.x + within.width; x += stepX) {
      if (free({ x, y: under, ...size })) return { x, y: under };
    }
    const right = within.x + within.width + CLEARANCE + row * stepX;
    for (let y = within.y + ZONE_TITLE; y < within.y + within.height; y += stepY) {
      if (free({ x: right, y, ...size })) return { x: right, y };
    }
  }
  return undefined;
};

const rightOfAll = (size: { width: number; height: number }, obstacles: readonly Box[]): { x: number; y: number } =>
  obstacles.length
    ? { x: Math.max(...obstacles.map(o => o.x + o.width)) + GAP * 2, y: Math.min(...obstacles.map(o => o.y)) }
    : { x: 0, y: 0 };

export function placeNode(
  size: { width: number; height: number },
  options: { anchors: readonly Anchor[]; direction: 'down' | 'right'; obstacles: readonly Box[]; within?: Box; frame?: Box; accept?: (box: Box) => boolean }
): { x: number; y: number } {
  const { anchors, direction, obstacles, within, frame, accept = () => true } = options;
  const free = (box: Box): boolean => clear(box, obstacles) && accept(box);
  // The source of an arrow into the new node leads: the node goes after it.
  const lead = anchors.find(a => a.after) ?? anchors[0];
  if (!lead) return (within && (insideZone(size, within, free) || besideZone(size, within, free))) || rightOfAll(size, obstacles);

  const down = direction === 'down';
  const [alongSize, acrossSize] = down ? [size.height, size.width] : [size.width, size.height];
  const [anchorAlong, anchorAcross] = down ? [lead.box.y, lead.box.x] : [lead.box.x, lead.box.y];
  const [anchorAlongSize, anchorAcrossSize] = down ? [lead.box.height, lead.box.width] : [lead.box.width, lead.box.height];
  const baseAlong = lead.after ? anchorAlong + anchorAlongSize + GAP : anchorAlong - alongSize - GAP;
  const baseAcross = anchorAcross + anchorAcrossSize / 2 - acrossSize / 2;
  const sign = lead.after ? 1 : -1;

  const candidate = (row: number, side: number, step: number): Box => {
    const [along, across] = [baseAlong + step * row * (alongSize + GAP), baseAcross + side * (acrossSize + GAP)];
    return down ? { x: across, y: along, ...size } : { x: along, y: across, ...size };
  };
  const sidesInOrder = [0, ...Array.from({ length: SIDEWAYS }, (_, i) => [i + 1, -(i + 1)]).flat()];
  // A frame clips what is above or left of its corner, which is the origin of its coordinates and does not move: inside it,
  // with room on the anchor's other side too, then anywhere below and right of that corner (the frame grows), and only then free.
  const tiers: Array<[Box | undefined, number[]]> = [
    ...(within ? [[within, [sign]] as [Box, number[]]] : []),
    ...(frame ? [[frame, [sign, -sign]] as [Box, number[]], [{ ...frame, width: Infinity, height: Infinity }, [sign, -sign]] as [Box, number[]]] : []),
    [undefined, [sign]]
  ];
  for (const [limit, signs] of tiers) {
    for (const direction of signs) {
      for (let row = 0; row < TRIES; row++) {
        for (const side of sidesInOrder) {
          const box = candidate(row, side, direction);
          if (free(box) && (!limit || inside(box, limit))) return { x: box.x, y: box.y };
        }
      }
    }
  }
  return (within && besideZone(size, within, free)) || rightOfAll(size, obstacles);
}

export const GANTT_UNSUPPORTED = 'update_diagram does not change Gantt charts: draw it again with layout_diagram (type "gantt"), or drag and resize the bars';

/** A step of a swimlane stays in its lane, in the first free spot after the step before it, never left of `start`. */
export function placeInLane(size: { width: number; height: number }, lane: Box, anchors: readonly Anchor[], obstacles: readonly Box[], start: number): { x: number; y: number } {
  const lead = anchors.find(a => a.after);
  const y = lane.y + Math.max(0, (lane.height - size.height) / 2);
  let x = Math.max(start, lead ? lead.box.x + lead.box.width + GAP : lane.x + GROUP_PAD);
  while (!clear({ x, y, ...size }, obstacles)) x += GAP / 2;
  return { x, y };
}

export const SEQUENCE_UNSUPPORTED = 'update_diagram does not change sequence diagrams yet: draw it again with layout_diagram (type "sequence"), or edit the shapes with the element tools';

/** A node of the canvas by its id, or by its label when only one has it. A miss says what is there. */
export function findNode(canvas: ExtractedDiagram, ref: string): ExtractedNode {
  const byLabel = canvas.nodes.filter(node => norm(node.label) === norm(ref));
  const found = canvas.nodes.find(node => node.id === ref) ?? (byLabel.length === 1 ? byLabel[0] : undefined);
  if (found) {
    // A participant's lifeline and ports go with it, which only a sequence diagram's own tools know about.
    if (found.kind === 'participant') throw new Error(SEQUENCE_UNSUPPORTED);
    if (found.kind === 'task' || found.kind === 'milestone') throw new Error(GANTT_UNSUPPORTED);
    return found;
  }
  const list = (nodes: readonly ExtractedNode[]): string => nodes.slice(0, 12).map(node => `${node.id} ("${node.label}")`).join(', ');
  if (byLabel.length > 1) throw new Error(`"${ref}" is more than one node: ${list(byLabel)}. Use the id.`);
  throw new Error(`There is no node "${ref}" on the canvas. It has: ${list(canvas.nodes)}${canvas.nodes.length > 12 ? ', …' : ''}`);
}

/** Whether a node is named by `ref`, by its id or its label (findNode then says which, or that it is more than one). */
export const mentions = (canvas: ExtractedDiagram, ref: string): boolean => canvas.nodes.some(node => node.id === ref || norm(node.label) === norm(ref));
