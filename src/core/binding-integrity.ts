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
const bindingsOf = (arrow: Arrow): string[] => [arrow.startBinding?.elementId, arrow.endBinding?.elementId].filter((id): id is string => !!id);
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

/** The ids an arrow is bound to: what to name in the `scope` of reconcileBindings when it changes. */
export const boundIds = (arrow: ServerElement): string[] => bindingsOf(arrow as Arrow);

/** Makes the two records agree, the arrow's binding being the one to trust: a binding to nothing is cleared, a shape lists exactly the arrows bound to it. Returns what changed. A `scope` limits the repair to those ids. */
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
