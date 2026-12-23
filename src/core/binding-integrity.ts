import type { ServerElement } from '../types.js';

// An arrow joined to a shape is recorded twice: in the arrow's startBinding/endBinding, and in the shape's boundElements. The
// editor drops an arrow that one side does not confirm, so the two must agree.
type Bound = { id: string; type: string };
type Binding = { elementId: string } | null | undefined;
type Arrow = ServerElement & { startBinding?: Binding; endBinding?: Binding };

export type BindingProblem =
  | { kind: 'stale-binding'; arrow: string; shape: string }
  | { kind: 'missing-back-reference'; arrow: string; shape: string }
  | { kind: 'stale-back-reference'; arrow: string; shape: string };

const isArrow = (e: ServerElement): boolean => e.type === 'arrow' || e.type === 'line';
/** The ids of the shapes an arrow is bound to. */
export const bindingsOf = (arrow: ServerElement): string[] => [(arrow as Arrow).startBinding?.elementId, (arrow as Arrow).endBinding?.elementId].filter((id): id is string => !!id);
const listed = (shape: ServerElement): Bound[] => (Array.isArray(shape.boundElements) ? (shape.boundElements as Bound[]) : []);

export function bindingProblems(all: readonly ServerElement[]): BindingProblem[] {
  const live = new Map(all.filter(e => !e.isDeleted).map(e => [e.id, e]));
  const problems: BindingProblem[] = [];
  for (const arrow of live.values()) {
    if (!isArrow(arrow)) continue;
    for (const id of new Set(bindingsOf(arrow))) {
      const shape = live.get(id);
      if (!shape) problems.push({ kind: 'stale-binding', arrow: arrow.id, shape: id });
      else if (!listed(shape).some(b => b.id === arrow.id)) problems.push({ kind: 'missing-back-reference', arrow: arrow.id, shape: id });
    }
  }
  for (const shape of live.values()) {
    for (const ref of listed(shape)) {
      if (ref.type !== 'arrow') continue;
      const arrow = live.get(ref.id) as Arrow | undefined;
      if (!arrow || !bindingsOf(arrow).includes(shape.id)) problems.push({ kind: 'stale-back-reference', arrow: ref.id, shape: shape.id });
    }
  }
  return problems;
}

/** An arrow told to start or end on another shape (`start`/`end`) is bound to it, unless the same update gives the binding itself. */
export function followEnds(arrow: ServerElement, update: Record<string, unknown>): void {
  const a = arrow as Arrow;
  for (const [end, side] of [['start', 'startBinding'], ['end', 'endBinding']] as const) {
    const target = (update[end] as { id?: string } | null | undefined)?.id;
    if (target && !(side in update)) a[side] = { elementId: target, focus: 0, gap: 4, fixedPoint: null } as Binding;
  }
}

/** Makes the two records agree, the arrow's binding being the one to trust: a binding to nothing is cleared, a shape lists exactly the arrows bound to it. Returns what changed. A `scope` limits the repair to those ids; without one the whole canvas is repaired. */
export function reconcileBindings(elements: Map<string, ServerElement>, scope?: ReadonlySet<string>): ServerElement[] {
  const changed = new Set<ServerElement>();
  const inScope = (id: string): boolean => !scope || scope.has(id);
  const live = (id: string): ServerElement | undefined => { const e = elements.get(id); return e && !e.isDeleted ? e : undefined; };
  const wanted = new Map<string, Set<string>>();
  for (const arrow of elements.values() as Iterable<Arrow>) {
    if (arrow.isDeleted || !isArrow(arrow)) continue;
    for (const side of ['startBinding', 'endBinding'] as const) {
      const id = arrow[side]?.elementId;
      if (!id) continue;
      if (!live(id)) { if (inScope(arrow.id)) { arrow[side] = null; changed.add(arrow); } continue; }
      if (!wanted.has(id)) wanted.set(id, new Set());
      wanted.get(id)!.add(arrow.id);
    }
  }
  for (const shape of elements.values()) {
    if (shape.isDeleted || !inScope(shape.id)) continue;
    const before = listed(shape);
    const keep = before.filter(b => b.type !== 'arrow' || wanted.get(shape.id)?.has(b.id));
    const have = new Set(keep.map(b => b.id));
    const add = [...(wanted.get(shape.id) ?? [])].filter(id => !have.has(id)).map((id): Bound => ({ id, type: 'arrow' }));
    if (keep.length === before.length && add.length === 0) continue;
    shape.boundElements = [...keep, ...add] as ServerElement['boundElements'];
    changed.add(shape);
  }
  return [...changed];
}

type Box = { x: number; y: number; width: number; height: number };
const boxed = (e: ServerElement): Box => ({ x: e.x, y: e.y, width: e.width ?? 0, height: e.height ?? 0 });

/**
 * Moves the end of an arrow joined to a shape that moved or was resized, leaving its bends and its other end where they are; an
 * elbow arrow stays at right angles. For an arrow with no `start` or `end` to rebuild it from. False when nothing has to move.
 */
export function followShape(arrow: ServerElement, before: ServerElement, after: ServerElement): boolean {
  const points = (arrow as { points?: Array<[number, number]> }).points;
  if (!points || points.length < 2) return false;
  const [was, now] = [boxed(before), boxed(after)];
  const at: Array<[number, number]> = points.map(([x, y]) => [arrow.x + x, arrow.y + y]);
  let moved = false;
  for (const [side, first] of [['startBinding', true], ['endBinding', false]] as const) {
    if ((arrow as Arrow)[side]?.elementId !== after.id) continue;
    const i = first ? 0 : at.length - 1;
    const j = first ? 1 : at.length - 2;
    const point = at[i]!;
    // Each coordinate goes with the side of the shape it is nearer to.
    const dx = point[0] > was.x + was.width / 2 ? now.x + now.width - was.x - was.width : now.x - was.x;
    const dy = point[1] > was.y + was.height / 2 ? now.y + now.height - was.y - was.height : now.y - was.y;
    // A shape that shrank a lot can leave the edge the end went by: an end on its side stays on it.
    const x = point[0] >= was.x && point[0] <= was.x + was.width ? Math.min(Math.max(point[0] + dx, now.x), now.x + now.width) : point[0] + dx;
    const y = point[1] >= was.y && point[1] <= was.y + was.height ? Math.min(Math.max(point[1] + dy, now.y), now.y + now.height) : point[1] + dy;
    if (x === point[0] && y === point[1]) continue;
    moved = true;
    const next = at[j]!;
    const level = Math.abs(next[1] - point[1]) < 0.5;
    at[i] = [x, y];
    if (!(arrow as { elbowed?: boolean }).elbowed) continue;
    // The segment at this end keeps its direction. With only the two ends, a step half way does that.
    if (at.length === 2) {
      const bend: Array<[number, number]> = level ? [[(x + next[0]) / 2, y], [(x + next[0]) / 2, next[1]]] : [[x, (y + next[1]) / 2], [next[0], (y + next[1]) / 2]];
      at.splice(1, 0, ...(first ? bend : bend.reverse()));
    } else at[j] = level ? [next[0], y] : [x, next[1]];
  }
  if (!moved) return false;
  const [x, y] = at[0]!;
  const next = at.map(p => [p[0] - x, p[1] - y] as [number, number]);
  const span = (axis: 0 | 1): number => Math.max(...next.map(p => p[axis])) - Math.min(...next.map(p => p[axis]));
  Object.assign(arrow, { x, y, points: next, width: span(0), height: span(1) });
  // A segment a person pinned is recorded by its index and end points, which must stay the arrow's own.
  const { fixedSegments } = arrow as { fixedSegments?: Array<{ index: number }> | null };
  if (fixedSegments?.length) Object.assign(arrow, { fixedSegments: fixedSegments.map(s => ({ ...s, start: next[s.index - 1], end: next[s.index] })) });
  return true;
}
