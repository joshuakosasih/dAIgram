import type { ServerElement } from '../types.js';
import { bindingProblems } from './binding-integrity.js';

export type IssueKind = 'text-overflow' | 'overlap' | 'arrow-crosses-shape' | 'label-crossed' | 'cramped' | 'oversized' | 'outside-frame' | 'unattached-arrow' | 'detached-arrow' | 'buried-arrow-end' | 'broken-binding' | 'crossing-arrows';

export interface LayoutIssue {
  kind: IssueKind;
  ids: string[];
  message: string;
}

export interface LayoutReport {
  ok: boolean;
  checked: number;
  issues: LayoutIssue[];
  /** Issues beyond the first `MAX_ISSUES`, by kind. */
  omitted?: Partial<Record<IssueKind, number>>;
  /** Elements whose evidence is only inferred: claims with nothing to check. Not a layout problem. */
  unverified?: number;
}

const MAX_ISSUES = 25;
// The worst first: a label that does not fit or a shape under another is wrong, a tight gap is only untidy.
const SEVERITY: IssueKind[] = ['text-overflow', 'overlap', 'arrow-crosses-shape', 'label-crossed', 'outside-frame', 'broken-binding', 'unattached-arrow', 'detached-arrow', 'buried-arrow-end', 'crossing-arrows', 'oversized', 'cramped'];

const SHAPES = new Set(['rectangle', 'diamond', 'ellipse', 'image', 'embeddable', 'iframe']);
const FRAMES = new Set(['frame', 'magicframe']);
// The guide says to leave 40 px between shapes; only under MIN_GAP is it worth reporting.
const MIN_GAP = 16;
// An arrow's end this far from the shape it is joined to has been left behind (an arrow stops a few px short at most).
const DETACHED = 24;
// An end this far inside the shape it is joined to is not at its edge: the arrow has been turned into one that aims at the middle.
const BURIED = 10;
// A measured label holding less than this share of the area its characters take is one the text has outgrown (narrow glyphs, a
// string of i and l, measure about 0.4 of it; a label of 34 characters kept at the size of a short one, 0.2).
const STALE_SHARE = 0.3;
const PADDING = 8;
// A box is oversized when it is this many times the area of its label's box and also wastes this much room.
const OVERSIZE_AREA = 5;
const OVERSIZE_WIDTH = 140;
const OVERSIZE_HEIGHT = 90;
// Overlaps smaller than this share of the smaller shape, or thinner than OVERLAP_MIN px, are edge contact.
const OVERLAP_SHARE = 0.02;
const OVERLAP_MIN = 4;
// An arrow end this close to a shape counts as touching it.
const TOUCH = 12;

export interface Box { x: number; y: number; w: number; h: number }
type Pt = [number, number];

const boxOf = (e: ServerElement): Box => ({ x: e.x, y: e.y, w: e.width ?? 0, h: e.height ?? 0 });
const area = (b: Box): number => b.w * b.h;
const overlapOf = (a: Box, b: Box): Box | null => {
  const [x0, y0] = [Math.max(a.x, b.x), Math.max(a.y, b.y)];
  const [x1, y1] = [Math.min(a.x + a.w, b.x + b.w), Math.min(a.y + a.h, b.y + b.h)];
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
};
const contains = (outer: Box, inner: Box, slack = 1): boolean =>
  outer.x - slack <= inner.x && outer.y - slack <= inner.y && outer.x + outer.w + slack >= inner.x + inner.w && outer.y + outer.h + slack >= inner.y + inner.h;

type Joined = ServerElement & { start?: { id: string }; end?: { id: string }; startBinding?: { elementId: string } | null; endBinding?: { elementId: string } | null };

/** The ids of the shapes an arrow starts and ends on: by `start`/`end` as drawn through the tools, or by the bindings the browser saves. */
export const arrowEnds = (arrow: ServerElement): [string | undefined, string | undefined] => {
  const a = arrow as Joined;
  return [a.start?.id ?? a.startBinding?.elementId, a.end?.id ?? a.endBinding?.elementId];
};

// Two segments cross when each has the other's ends on its two sides. Ends that touch, or runs that lie along one another, do not count.
export const cross = (a: Pt, b: Pt, c: Pt, d: Pt): boolean => {
  const side = (p: Pt, q: Pt, r: Pt): number => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
};

const label = (e: ServerElement): string => (e.type === 'text' ? `text "${String(e.text ?? '').slice(0, 24)}"` : `${e.type} ${e.id}`);

// A text's size when the browser has not measured it: about 0.6 em wide per character, 1.25 em per line.
export const CHAR_EM = 0.6;
const LINE_EM = 1.25;
function textNeeds(text: string, fontSize: number, width: number): { w: number; h: number } {
  const perLine = Math.max(1, Math.floor(width / (fontSize * CHAR_EM)));
  const lines = text.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / perLine)), 0);
  const widest = Math.min(width, Math.max(...text.split('\n').map(l => l.length)) * fontSize * CHAR_EM);
  return { w: widest, h: lines * fontSize * LINE_EM };
}

// The lines of a paragraph wrapped at its spaces, as the editor wraps it: a word longer than a line is broken.
function wrapAt(paragraph: string, length: number): string[] {
  const lines: string[] = [];
  for (const word of paragraph.split(' ')) {
    for (let at = 0; at === 0 || at < word.length; at += length) {
      const part = word.slice(at, at + length);
      const last = lines.at(-1);
      if (last !== undefined && last.length + 1 + part.length <= length) lines[lines.length - 1] = `${last} ${part}`;
      else lines.push(part);
    }
  }
  return lines;
}

function wrappedNeeds(text: string, fontSize: number, width: number): { w: number; h: number } {
  const perLine = Math.max(1, Math.floor(width / (fontSize * CHAR_EM)));
  const lines = text.split('\n').flatMap(paragraph => wrapAt(paragraph, perLine));
  return { w: Math.max(...lines.map(line => line.length)) * fontSize * CHAR_EM, h: lines.length * fontSize * LINE_EM };
}

/** The size of a text that has just been changed, before the browser measures it again; `width` is that of a text kept to one. */
export const estimatedTextSize = (text: string, fontSize: number, width = Infinity): { width: number; height: number } => {
  const { w, h } = wrappedNeeds(text, fontSize, width);
  return { width: Math.ceil(w), height: Math.ceil(h) };
};

// An arrow that runs left or up has a positive width but starts at x, so the box it fills comes from its points.
export function extentOf(e: ServerElement): Box {
  if (!((e as { points?: unknown[] }).points?.length)) return boxOf(e);
  const path = pathOf(e);
  const [xs, ys] = [path.map(p => p[0]), path.map(p => p[1])];
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

export function pathOf(arrow: ServerElement): Pt[] {
  const points = ((arrow as { points?: Array<Pt | { x: number; y: number }> }).points ?? []).map((p): Pt => (Array.isArray(p) ? p : [p.x, p.y]));
  return points.length >= 2 ? points.map(([px, py]): Pt => [arrow.x + px, arrow.y + py]) : [[arrow.x, arrow.y], [arrow.x + (arrow.width ?? 0), arrow.y + (arrow.height ?? 0)]];
}

// Where the editor centres an arrow's label: on the middle point of an odd number of points, else halfway along the middle segment.
export function labelAnchor(path: readonly Pt[]): Pt {
  const mid = Math.floor(path.length / 2);
  if (path.length % 2 === 1) return path[mid]!;
  const [a, b] = [path[mid - 1]!, path[mid]!];
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

/** The text and size of an arrow's label; null when it has none. */
export function arrowLabel(arrow: ServerElement, bound?: ServerElement): { text: string; w: number; h: number } | null {
  if (bound?.width && bound.height) return { text: bound.text ?? '', w: bound.width, h: bound.height };
  const label = (arrow as { label?: { text?: string; fontSize?: number } }).label;
  const text = bound?.text ?? label?.text;
  if (!text) return null;
  const fontSize = Number(bound?.fontSize ?? label?.fontSize ?? 14);
  // The editor wraps an arrow's label to this width.
  return { text, ...wrappedNeeds(text, fontSize, Math.max(0.7 * extentOf(arrow).w, 11 * fontSize)) };
}

// The blank above and below the letters in a line box: a line that only grazes it hides nothing.
const LEADING = 2;
/** A label's box trimmed to its letters. */
export const lettersOf = (box: Box): Box => ({ ...box, y: box.y + LEADING, h: box.h - 2 * LEADING });

// Where an arrow's label is drawn: where its text element is, or else where the editor would put it on this path.
function labelBoxOf(arrow: ServerElement, path: readonly Pt[], text?: ServerElement): { box: Box; text: string } | null {
  if (text?.width && text.height) return { box: boxOf(text), text: text.text ?? '' };
  const label = arrowLabel(arrow, text);
  if (!label) return null;
  const [x, y] = labelAnchor(path);
  return { box: { x: x - label.w / 2, y: y - label.h / 2, w: label.w, h: label.h }, text: label.text };
}

const crossesInterior = (a: Pt, b: Pt, r: Box): boolean =>
  Math.max(a[0], b[0]) > r.x && Math.min(a[0], b[0]) < r.x + r.w && Math.max(a[1], b[1]) > r.y && Math.min(a[1], b[1]) < r.y + r.h;

// Right-angled paths are checked exactly; a slanted segment is sampled along its length.
export function segmentCrosses(a: Pt, b: Pt, r: Box): boolean {
  // Most shapes are nowhere near a segment; one comparison of boxes settles those before any sampling.
  if (!crossesInterior(a, b, r)) return false;
  if (a[0] === b[0] || a[1] === b[1]) return true;
  const steps = Math.min(400, Math.max(2, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 6)));
  for (let i = 1; i < steps; i++) {
    const [x, y] = [a[0] + ((b[0] - a[0]) * i) / steps, a[1] + ((b[1] - a[1]) * i) / steps];
    if (x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h) return true;
  }
  return false;
}

// The share of a shape's width and height that text can use, as Excalidraw lays a label out: the rectangle inscribed in a diamond is
// half of it each way, in an ellipse 0.707, less the 5 px it keeps clear (10 across). A rectangle has all of it, less our padding.
const INSCRIBED: Record<string, number> = { diamond: 0.5, ellipse: Math.SQRT1_2 };
// A label the browser measured needs only the 5 px the editor keeps: a box it grew for its label would otherwise be reported.
const clearance = (shape: ServerElement, measured: boolean): number => (measured || shape.type in INSCRIBED ? 10 : 2 * PADDING);
const roomOf = (shape: ServerElement, measured = false): { w: number; h: number } => {
  const share = INSCRIBED[shape.type] ?? 1;
  return { w: Math.max(10, (shape.width ?? 0) * share - clearance(shape, measured)), h: (shape.height ?? 0) * share - clearance(shape, measured) };
};

/** The size a shape's label needs, without padding; null when it has no label. */
export function labelNeeds(shape: ServerElement, bound?: ServerElement): { w: number; h: number; measured?: boolean } | null {
  // A label is a bound text element once the browser has saved it, and `label: { text }` (or `text`) on the shape before.
  const text = String(bound?.text ?? (shape as { label?: { text?: string } }).label?.text ?? shape.text ?? '').trim();
  if (!text || shape.type === 'image') return null;
  const fontSize = Number(bound?.fontSize ?? shape.fontSize ?? 20);
  const estimate = textNeeds(text, fontSize, roomOf(shape).w);
  // The browser's own measure is better than the estimate (it wraps as Excalidraw does), unless the text was changed since:
  // a label that has grown keeps its old size, which then holds clearly less than the characters need.
  const characters = text.replace(/\s/g, '').length;
  const least = characters * fontSize * CHAR_EM * fontSize * LINE_EM;
  if (bound?.width && bound.height && bound.width * bound.height >= STALE_SHARE * least) return { w: bound.width, h: bound.height, measured: true };
  return estimate;
}

/** The size a shape must grow to so its label fits, or null when it already does (shapes only grow). */
export function fittedSize(shape: ServerElement, bound?: ServerElement): { width: number; height: number } | null {
  const needs = labelNeeds(shape, bound);
  if (!needs) return null;
  const share = INSCRIBED[shape.type] ?? 1;
  const grown = (w: number, h: number, measured = false): { width: number; height: number } => ({
    width: Math.max(shape.width ?? 0, Math.ceil((w + clearance(shape, measured)) / share)),
    height: Math.max(shape.height ?? 0, Math.ceil((h + clearance(shape, measured)) / share))
  });
  const size = grown(needs.w, needs.h, needs.measured);
  if (size.width <= (shape.width ?? 0) + 2 && size.height <= (shape.height ?? 0) + 2) return null;
  if (shape.type !== 'diamond') return size;
  // A measured label stays as it is until a browser wraps it again, so the shape must hold it that way too.
  return widenedDiamond(shape, bound, (w, h) => {
    const wrapped = grown(w, h);
    return needs.measured ? { width: Math.max(wrapped.width, size.width), height: Math.max(wrapped.height, size.height) } : wrapped;
  });
}

// Text has only half of a diamond's width, so growing to the lines it wraps to now would make a tall sliver: the line length
// is picked that brings the diamond nearest to twice as wide as it is high.
function widenedDiamond(shape: ServerElement, bound: ServerElement | undefined, grown: (w: number, h: number) => { width: number; height: number }): { width: number; height: number } {
  const text = String(bound?.originalText ?? bound?.text ?? (shape as { label?: { text?: string } }).label?.text ?? shape.text ?? '').trim();
  const fontSize = Number(bound?.fontSize ?? shape.fontSize ?? 20);
  const typed = text.split('\n');
  const longest = Math.max(...typed.map(line => line.length));
  const word = Math.max(...text.split(/\s/).map(part => part.length));
  const wrapped = Array.from({ length: longest - word + 1 }, (_, i) => typed.flatMap(line => wrapAt(line, word + i)));
  const off = (size: { width: number; height: number }): number => Math.abs(Math.log(size.width / size.height / 2));
  return wrapped
    .map(lines => grown(Math.max(...lines.map(line => line.length)) * fontSize * CHAR_EM, lines.length * fontSize * LINE_EM))
    .reduce((best, next) => (off(next) < off(best) ? next : best));
}

const onLifeline = (e?: ServerElement): boolean => ['lifeline', 'port'].includes((e?.customData?.intent as { part?: string } | undefined)?.part ?? '');

const onTimeline = (e?: ServerElement): boolean => ['task', 'milestone'].includes((e?.customData?.intent as { kind?: string } | undefined)?.kind ?? '');

const isLane = (e: ServerElement): boolean => !!(e.customData?.intent as { lane?: string } | undefined)?.lane;

/** Looks for what makes a diagram hard to read, without drawing it: a pure function of the elements. */
export function checkLayout(all: readonly ServerElement[]): LayoutReport {
  const elements = all.filter(e => !e.isDeleted);
  const byId = new Map(elements.map(e => [e.id, e]));
  const issues: LayoutIssue[] = [];
  const add = (kind: IssueKind, ids: string[], message: string): void => { issues.push({ kind, ids, message }); };

  const shapes = elements.filter(e => SHAPES.has(e.type));
  const texts = elements.filter(e => e.type === 'text');
  // A line joined to nothing is decoration (a divider, a lifeline), not a connector.
  const arrows = elements.filter(e => e.type === 'arrow' || (e.type === 'line' && arrowEnds(e).some(Boolean)));
  const boundText = new Map<string, ServerElement>();
  for (const t of texts) if (t.containerId && byId.has(t.containerId)) boundText.set(t.containerId, t);

  // 1. A label that does not fit its shape.
  for (const s of shapes) {
    const box = boxOf(s);
    const needs = labelNeeds(s, boundText.get(s.id));
    if (!needs) continue;
    const { w: roomW, h: roomH } = roomOf(s, needs.measured);
    // What a diamond or an ellipse can show of a label is its inscribed part, so that is what is weighed against the label.
    const share = INSCRIBED[s.type] ?? 1;
    const usable = { w: box.w * share, h: box.h * share };
    if (needs.h > roomH + 2 || needs.w > roomW + 2) {
      add('text-overflow', [s.id], `${label(s)} is ${Math.round(box.w)}x${Math.round(box.h)} but its label needs about ${Math.round(needs.w + 2 * PADDING)}x${Math.round(needs.h + 2 * PADDING)} with padding: widen or heighten it, or shorten the text`);
    } else if (s.customData?.intent?.part !== 'header' /* a title bar is as wide as its table */ && s.strokeColor !== 'transparent' /* a box with no outline is a cloud's or a cylinder's, which holds more than its label */ && usable.w * usable.h > OVERSIZE_AREA * (needs.w + 2 * PADDING) * (needs.h + 2 * PADDING) && (usable.w - needs.w > OVERSIZE_WIDTH || usable.h - needs.h > OVERSIZE_HEIGHT)) {
      add('oversized', [s.id], `${label(s)} is ${Math.round(box.w)}x${Math.round(box.h)} for a label of about ${Math.round(needs.w + 2 * PADDING)}x${Math.round(needs.h + 2 * PADDING)} with padding: shrink it`);
    }
  }

  // 2. Shapes and free text on top of each other. One that holds the other (a zone, a backdrop, a label inside) is fine.
  const placed = [...shapes, ...texts.filter(t => !t.containerId)];
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const [a, b] = [placed[i]!, placed[j]!];
      const [ba, bb] = [boxOf(a), boxOf(b)];
      const both = overlapOf(ba, bb);
      if (!both || contains(ba, bb) || contains(bb, ba)) continue;
      if (area(both) < OVERLAP_SHARE * Math.min(area(ba), area(bb)) || both.w < OVERLAP_MIN || both.h < OVERLAP_MIN) continue;
      add('overlap', [a.id, b.id], `${label(a)} and ${label(b)} overlap by ${Math.round(both.w)}x${Math.round(both.h)}: move one, or send the background behind with reorder_elements`);
    }
  }

  // 3. Arrows through shapes they do not join, and arrows joined to nothing.
  const paths = new Map(arrows.map(a => [a.id, pathOf(a)]));
  for (const arrow of arrows) {
    const path = paths.get(arrow.id)!;
    const [start, end] = arrowEnds(arrow);
    const joined = new Set([start, end].filter((id): id is string => !!id));
    const message = joined.size > 0 && [...joined].every(id => onLifeline(byId.get(id)));
    // A dependency of a Gantt chart drops through the rows between its two tasks, under their bars.
    const dependency = joined.size > 0 && [...joined].every(id => onTimeline(byId.get(id)));
    const backdrops = [...joined].map(id => byId.get(id)).filter((e): e is ServerElement => !!e).map(boxOf);
    // The title of a zone behind the arrow's ends is annotation, not something the arrow must avoid.
    const zones = shapes.filter(z => !joined.has(z.id) && backdrops.some(b => contains(boxOf(z), b))).map(boxOf);
    for (const s of [...shapes, ...texts.filter(t => !t.containerId && t.width && t.height && !zones.some(z => contains(z, boxOf(t))))]) {
      if (joined.has(s.id) || s.type === 'image' || isLane(s)) continue;
      // A message between two participants is meant to cross the lifelines between them.
      if (message && onLifeline(s)) continue;
      if (dependency && onTimeline(s)) continue;
      const box = boxOf(s);
      if (backdrops.some(b => contains(box, b))) continue;
      if (contains(box, { x: path[0]![0], y: path[0]![1], w: 0, h: 0 })) continue;
      if (path.slice(1).some((p, i) => segmentCrosses(path[i]!, p, box))) {
        add('arrow-crosses-shape', [arrow.id, s.id], `arrow ${arrow.id} passes through ${label(s)}: re-route it with route_arrows, or move the shape`);
      }
    }
    const drawn = labelBoxOf(arrow, path, boundText.get(arrow.id));
    if (drawn) {
      const letters = lettersOf(drawn.box);
      for (const other of arrows) {
        if (other.id === arrow.id) continue;
        const line = paths.get(other.id)!;
        const theirs = labelBoxOf(other, line, boundText.get(other.id));
        if (theirs && arrow.id < other.id && overlapOf(letters, lettersOf(theirs.box))) {
          add('label-crossed', [arrow.id, other.id], `the labels "${drawn.text}" and "${theirs.text}" of arrows ${arrow.id} and ${other.id} lie on each other: move a shape, or shorten a label`);
        }
        if (line.slice(1).some((p, i) => segmentCrosses(line[i]!, p, letters))) {
          add('label-crossed', [other.id, arrow.id], `arrow ${other.id} runs through the label "${drawn.text}" of arrow ${arrow.id}: re-route one of them with route_arrows, or move a shape`);
        }
      }
    }
    // An arrow joined to a shape has its end on the shape: one left behind by a move is joined on paper only.
    for (const [id, point] of [[start, path[0]!], [end, path.at(-1)!]] as const) {
      const shape = id ? byId.get(id) : undefined;
      if (!shape || !SHAPES.has(shape.type)) continue;
      const b = boxOf(shape);
      const away = Math.hypot(Math.max(b.x - point[0], point[0] - (b.x + b.w), 0), Math.max(b.y - point[1], point[1] - (b.y + b.h), 0));
      if (away > DETACHED) add('detached-arrow', [arrow.id, shape.id], `arrow ${arrow.id} is joined to ${label(shape)} but ends ${Math.round(away)} px from it: re-route it with route_arrows`);
      const deep = Math.min(point[0] - b.x, b.x + b.w - point[0], point[1] - b.y, b.y + b.h - point[1]);
      // A table's card has its edge hidden, and the outline of a diamond or an ellipse lies inside its box: only a rectangle is held to this.
      if (deep > BURIED && shape.type === 'rectangle' && shape.customData?.intent?.kind !== 'table') add('buried-arrow-end', [arrow.id, shape.id], `arrow ${arrow.id} ends ${Math.round(deep)} px inside ${label(shape)}, not at its edge: re-route it with route_arrows`);
    }
    if (!start && !end && arrow.type === 'arrow') {
      const touches = (p: Pt): boolean => shapes.some(s => { const b = boxOf(s); return p[0] >= b.x - TOUCH && p[0] <= b.x + b.w + TOUCH && p[1] >= b.y - TOUCH && p[1] <= b.y + b.h + TOUCH; });
      if (!touches(path[0]!) && !touches(path.at(-1)!)) add('unattached-arrow', [arrow.id], `arrow ${arrow.id} is joined to nothing: give it startElementId and endElementId`);
    }
  }

  // Arrows that leave or reach one shape and cross each other: swapping where they meet it untangles them. A trunk (arrows left
  // lying together on purpose) only touches and runs along, so it is not reported.
  for (let i = 0; i < arrows.length; i++) {
    for (let j = i + 1; j < arrows.length; j++) {
      const [a, b] = [arrows[i]!, arrows[j]!];
      const [ea, eb] = [arrowEnds(a), arrowEnds(b)];
      const shared = ea.find(id => id && eb.includes(id));
      if (!shared) continue;
      const [pa, pb] = [paths.get(a.id)!, paths.get(b.id)!];
      if (pa.slice(1).some((p, k) => pb.slice(1).some((q, m) => cross(pa[k]!, p, pb[m]!, q)))) {
        add('crossing-arrows', [a.id, b.id], `arrows ${a.id} and ${b.id} both join ${shared} and cross: if route_arrows has already been run on them, running it again will not change this: move one of the shapes, route them with trunk if they are meant to share a stretch, or leave the crossing and say so`);
      }
    }
  }

  for (const problem of bindingProblems(elements)) {
    const [arrow, shape] = [problem.arrow, problem.shape];
    const text = problem.kind === 'stale-binding'
      ? `arrow ${arrow} is bound to ${shape}, which is not on the canvas`
      : problem.kind === 'missing-back-reference'
        ? `arrow ${arrow} is bound to ${shape}, but ${shape} does not list it, so it will not follow ${shape} when that moves`
        : `${shape} lists arrow ${arrow}, which is not bound to it (or is gone), so moving ${shape} may pull on nothing`;
    add('broken-binding', [arrow, shape], `${text}: update_element on the arrow repairs both records`);
  }

  // 4. Neighbours too close, and anything outside the frame it belongs to.
  for (let i = 0; i < shapes.length; i++) {
    for (let j = i + 1; j < shapes.length; j++) {
      const [a, b] = [boxOf(shapes[i]!), boxOf(shapes[j]!)];
      // The rows and header of one table touch by design.
      const [ia, ib] = [shapes[i]!.customData?.intent?.id, shapes[j]!.customData?.intent?.id];
      // Lanes lie against each other by design.
      if (overlapOf(a, b) || (isLane(shapes[i]!) && isLane(shapes[j]!)) || shapes[i]!.frameId !== shapes[j]!.frameId || (ia !== undefined && ia === ib)) continue;
      const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
      const gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
      const sideBySide = gapX >= 0 && gapY < 0;
      const stacked = gapY >= 0 && gapX < 0;
      const gap = sideBySide ? gapX : stacked ? gapY : Infinity;
      if (gap < MIN_GAP) add('cramped', [shapes[i]!.id, shapes[j]!.id], `${label(shapes[i]!)} and ${label(shapes[j]!)} are ${Math.round(gap)} px apart: leave at least 40`);
    }
  }
  for (const e of elements) {
    if (!e.frameId || FRAMES.has(e.type)) continue;
    const frame = byId.get(e.frameId);
    if (!frame) continue;
    if (!contains(boxOf(frame), extentOf(e), 2)) add('outside-frame', [e.id, frame.id], `${label(e)} reaches outside the frame "${(frame as { name?: string }).name ?? frame.id}", where it is clipped`);
  }

  const order = (kind: IssueKind): number => SEVERITY.indexOf(kind);
  issues.sort((a, b) => order(a.kind) - order(b.kind));
  const omitted: Partial<Record<IssueKind, number>> = {};
  for (const extra of issues.slice(MAX_ISSUES)) omitted[extra.kind] = (omitted[extra.kind] ?? 0) + 1;
  const unverified = elements.filter(e => (e.customData?.evidence as { grade?: unknown } | undefined)?.grade === 'inferred').length;
  return { ok: issues.length === 0, checked: elements.length, issues: issues.slice(0, MAX_ISSUES), ...(Object.keys(omitted).length ? { omitted } : {}), ...(unverified ? { unverified } : {}) };
}
