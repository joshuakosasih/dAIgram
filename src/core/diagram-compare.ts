import type { ServerElement } from '../types.js';
import { PALETTE } from './diagram-layout.js';
import type { Evidence } from './evidence.js';
import { isShapeKind } from './shapes.js';
import { extractDiagram, type ExtractedDiagram, type ExtractedEdge, type ExtractedNode } from './diagram-extract.js';
import { norm } from './links.js';
import { squeezed } from './compare-focus.js';

export interface Comparison {
  same: boolean;
  added: { nodes: string[]; edges: string[]; groups: string[] };
  removed: { nodes: string[]; edges: string[]; groups: string[] };
  /** What a node, arrow or group that is in both says differently; `rows` gives a card's lines that went (before) and came (after). */
  changed: Array<{ name: string; what: string; before: string; after: string }>;
  /** What could not be read as part of a diagram, such as an arrow not attached at both ends. */
  warnings?: string[];
}

/** The two scenes redrawn to be looked at side by side: what differs is coloured, the rest is faded. */
export interface MarkedScenes { before: ServerElement[]; after: ServerElement[] }

/** `kept`: a row that stayed, in a table that changed: not coloured and not faded. */
type Mark = 'added' | 'removed' | 'changed' | 'kept';
const COLOURS: Record<Exclude<Mark, 'kept'>, { strokeColor: string; backgroundColor: string }> = {
  added: { strokeColor: '#2f9e44', backgroundColor: '#8ce99a' },
  removed: { strokeColor: '#e03131', backgroundColor: '#ffa8a8' },
  changed: { strokeColor: '#e8590c', backgroundColor: '#ffc078' }
};
const FADED = 55;

/** Every element a node is drawn with. */
const drawnWith = (node: ExtractedNode): string[] =>
  [node.element, node.parts?.header, node.parts?.body, node.labelElement, ...Object.values(node.columns ?? {}), ...(node.contents ?? [])].filter((id): id is string => !!id);

/** The ids an element can be drawn as a part of: its own first. */
function ownersOf(e: ServerElement): string[] {
  const shapeGroup = (e.groupIds as string[] | undefined)?.find(g => g.endsWith(':shape'))?.slice(0, -':shape'.length);
  return [e.id, e.containerId, shapeGroup, e.customData?.subtextOf] as string[];
}

function marked(elements: readonly ServerElement[], marks: ReadonlyMap<string, Mark>): ServerElement[] {
  const markOf = (e: ServerElement): Mark | undefined => ownersOf(e).map(id => marks.get(id)).find(Boolean);
  return elements.filter(e => !e.isDeleted).map(e => {
    const mark = markOf(e);
    if (!mark) return { ...e, opacity: FADED };
    if (mark === 'kept') return { ...e, opacity: 100 };
    const { strokeColor, backgroundColor } = COLOURS[mark];
    // A see-through piece (the box of a cylinder, a label) stays see-through.
    const painted = e.type !== 'text' && e.backgroundColor && e.backgroundColor !== 'transparent';
    return { ...e, opacity: 100, ...(e.strokeColor === 'transparent' ? {} : { strokeColor, ...(e.type === 'text' ? {} : { strokeWidth: 4 }) }), ...(painted ? { backgroundColor } : {}) };
  });
}

/** The text of each column's row of a table drawn with its columns as shapes. */
function rowTexts(node: ExtractedNode, elements: readonly ServerElement[], byId: ReadonlyMap<string, ServerElement>): Map<string, string> {
  const textIn = (id: string): string => {
    const own = byId.get(id) as (ServerElement & { label?: { text?: string } }) | undefined;
    const text = own?.label?.text ?? elements.find(e => e.type === 'text' && e.containerId === id && !e.isDeleted)?.text;
    return String(text ?? '').replace(/\s+/g, ' ').trim();
  };
  return new Map(Object.entries(node.columns ?? {}).map(([column, id]) => [column, textIn(id)]));
}

/** Pairs of the same thing in both: by id, then by a name that only one of those left over has. */
function pair<T extends { id: string }>(before: readonly T[], after: readonly T[], name: (item: T) => string): Map<T, T> {
  const pairs = new Map<T, T>();
  const taken = new Set<T>();
  const join = (a: T, b: T | undefined): void => { if (b) { pairs.set(a, b); taken.add(b); } };
  // Ids can repeat (a copied group keeps its own), so each is taken once.
  const byId = queues(after, b => b.id);
  for (const a of before) join(a, byId.get(a.id)?.shift());
  const byName = new Map<string, Set<T>>();
  for (const b of after) {
    if (taken.has(b)) continue;
    const key = norm(name(b));
    (byName.get(key) ?? byName.set(key, new Set()).get(key)!).add(b);
  }
  for (const a of before) {
    if (pairs.has(a)) continue;
    const named = byName.get(norm(name(a)));
    if (named?.size !== 1) continue;
    const [only] = named;
    join(a, only);
    named.clear();
  }
  return pairs;
}

/** The items of each key, in their order. */
function queues<T>(items: Iterable<T>, key: (item: T) => string): Map<string, T[]> {
  const found = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    (found.get(k) ?? found.set(k, []).get(k)!).push(item);
  }
  return found;
}

/** What an arrow says besides the two things it joins. */
function said(edge: ExtractedEdge): Record<string, string> {
  return {
    label: edge.label ?? '',
    evidence: cites(edge.evidence),
    style: edge.style ?? 'solid',
    relation: edge.relation ?? '',
    heads: [edge.both ? 'both ends' : '', edge.heads?.from ?? '', edge.heads?.to ?? ''].filter(Boolean).join(' '),
    cardinality: edge.cardinality ? `${edge.cardinality.from ?? ''} to ${edge.cardinality.to ?? ''}` : '',
    column: edge.fromColumn || edge.toColumn ? `${edge.fromColumn ?? 'the table'} to ${edge.toColumn ?? 'the table'}` : ''
  };
}
/** The editor keeps a label's line wraps in its text, which are not a change; its letter case and numbering are. */
const unwrapped = (text: string): string => text.replace(/\s+/g, ' ').trim();
const reads = (a: string, b: string): boolean => unwrapped(a) === unwrapped(b);

// A name is repeated by every group and arrow that touches it, so one very long label would multiply in the report.
const LONGEST_NAME = 200;
const short = (name: string): string => (name.length > LONGEST_NAME ? `${name.slice(0, LONGEST_NAME)}…` : name);
// Likewise a group's members: many groups that hold the same many nodes would list them all, group by group.
const MOST_MEMBERS = 50;

/** Marks the outline and the title of each group. */
function markGroups(marks: Map<string, Mark>, groups: readonly ExtractedDiagram['groups'][number][], as: Mark): void {
  for (const group of groups) {
    marks.set(group.element, as);
    if (group.title) marks.set(group.title, as);
  }
}

/** The name of a node or group by its id. */
function namesOf(diagram: ExtractedDiagram): (id: string) => string {
  const labels = new Map<string, string>();
  for (const item of [...diagram.nodes, ...diagram.groups]) if (item.label && !labels.has(item.id)) labels.set(item.id, item.label);
  return id => short(labels.get(id) || id);
}

/** Writes out who is in a group. The names are sorted once, not per group. */
function membersIn(diagram: ExtractedDiagram, nameOf: (id: string) => string): (ids: readonly string[]) => string {
  const sorted = diagram.nodes.map(n => [nameOf(n.id), n.id] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return ids => {
    const wanted = new Set(ids);
    const names: string[] = [];
    for (const [name, id] of sorted) {
      if (names.length === MOST_MEMBERS) break;
      if (wanted.has(id)) names.push(name);
    }
    return names.join(', ') + (ids.length > names.length ? ` and ${ids.length - names.length} more` : '');
  };
}

/** A node's colour, by name. */
function colourOf(node: ExtractedNode, byId: ReadonlyMap<string, ServerElement>): string {
  // A cylinder or a cloud is painted on its pieces and a card on its title bar; what another node holds is not its colour.
  const painted = byId.get(node.parts?.header ?? (isShapeKind(node.kind) ? node.contents?.[0] : undefined) ?? node.element);
  const stroke = String(painted?.strokeColor ?? '');
  return Object.entries(PALETTE).find(([, colour]) => colour.stroke === stroke)?.[0] ?? stroke;
}

/** What evidence says, without the commit, which moves on while the lines it points at stay. */
const cites = (e: Evidence | undefined): string => (e ? [e.grade, e.file, e.lines?.join('-'), e.symbol, e.quote].filter(Boolean).join(' ') : '');

interface Side { diagram: ExtractedDiagram; marks: ReadonlyMap<string, Mark>; idOf: (id: string) => string; byId: ReadonlyMap<string, ServerElement> }

/** How far apart the boxes of two elements are. */
function gap(a: ServerElement, b: ServerElement): number {
  const between = (from: number, size: number, other: number, otherSize: number): number => Math.max(0, other - from - size, from - other - otherSize);
  return Math.hypot(between(a.x, a.width ?? 0, b.x, b.width ?? 0), between(a.y, a.height ?? 0, b.y, b.height ?? 0));
}

/** The nodes lying nearest to each changed node or group, joined to it or not. */
function lyingNear({ diagram, idOf, byId }: Side, changed: ReadonlySet<string>, count: number): string[] {
  const groups = diagram.groups.filter(g => changed.has(idOf(g.id)));
  // What a changed group holds is drawn anyway, and must not use up the count.
  const held = new Set(groups.flatMap(g => g.nodes));
  const others = diagram.nodes.filter(n => !changed.has(idOf(n.id)) && !held.has(n.id));
  return [...diagram.nodes.filter(n => changed.has(idOf(n.id))), ...groups].flatMap(node => {
    const from = byId.get(node.element)!;
    // Kept sorted by hand: sorting every other box for each changed one is ten times slower on a large scene.
    const nearest: Array<{ id: string; far: number }> = [];
    for (const other of others) {
      const far = gap(from, byId.get(other.element)!);
      if (nearest.length === count && far >= nearest[count - 1]!.far) continue;
      const at = nearest.findIndex(n => n.far > far);
      nearest.splice(at < 0 ? nearest.length : at, 0, { id: idOf(other.id), far });
      nearest.length = Math.min(nearest.length, count);
    }
    return nearest.map(n => n.id);
  });
}

/** The elements to keep of each side: what is marked and what an arrow joins it to, plus the `around` nodes lying nearest. Undefined when no node or arrow is marked. */
function nearChanges(sides: readonly Side[], around: number): Array<Set<string>> | undefined {
  const differs = (marks: ReadonlyMap<string, Mark>, id: string): boolean => marks.has(id) && marks.get(id) !== 'kept';
  const changed = new Set<string>();
  for (const { diagram, marks, idOf } of sides) {
    for (const node of diagram.nodes) if (differs(marks, node.element)) changed.add(idOf(node.id));
    for (const edge of diagram.edges) if (differs(marks, edge.element)) { changed.add(idOf(edge.from)); changed.add(idOf(edge.to)); }
    for (const group of diagram.groups) if (differs(marks, group.element)) for (const id of group.nodes) changed.add(idOf(id));
  }
  if (!changed.size) return undefined;
  const near = new Set(changed);
  for (const { diagram, idOf } of sides) {
    for (const { from, to } of diagram.edges) {
      if (changed.has(idOf(from))) near.add(idOf(to));
      if (changed.has(idOf(to))) near.add(idOf(from));
    }
  }
  if (around > 0) for (const side of sides) for (const id of lyingNear(side, changed, around)) near.add(id);
  // A group an arrow joins is drawn with what it holds.
  for (const { diagram, idOf } of sides) {
    for (const group of diagram.groups) if (near.has(idOf(group.id))) for (const id of group.nodes) near.add(idOf(id));
  }
  return sides.map(({ diagram, marks, idOf }) => new Set([
    ...diagram.nodes.filter(n => near.has(idOf(n.id))).flatMap(n => [...drawnWith(n), ...(n.lifeline ?? [])]),
    ...diagram.edges.filter(e => near.has(idOf(e.from)) && near.has(idOf(e.to))).map(e => e.element),
    ...diagram.groups.filter(g => near.has(idOf(g.id)) || differs(marks, g.element)).flatMap(g => [g.element, ...(g.title ? [g.title] : [])])
  ]));
}

/** What changed from one scene's diagram to another's. With `focus`, the scenes hold only the changes and their neighbours, and `around` nodes lying nearest each. */
export function compareDiagrams(beforeElements: readonly ServerElement[], afterElements: readonly ServerElement[], options: { focus?: boolean; around?: number } = {}): { comparison: Comparison; scenes: MarkedScenes } {
  const [before, after] = [extractDiagram(beforeElements), extractDiagram(afterElements)];
  const nodes = pair(before.nodes, after.nodes, n => n.label);
  const groups = pair(before.groups, after.groups, g => g.label);
  // The older diagram's ids as the newer one has them.
  const now = new Map([...nodes, ...groups].map(([a, b]) => [a.id, b.id]));
  const [nameBefore, nameAfter] = [namesOf(before), namesOf(after)];
  const edgeName = (nameOf: (id: string) => string, e: ExtractedEdge): string => `${nameOf(e.from)} → ${nameOf(e.to)}`;

  // Arrows that say the same are paired first, so one that changed is not mistaken for a neighbour that did not.
  const edges = new Map<ExtractedEdge, ExtractedEdge>();
  const free = new Set(after.edges);
  const sameWay = (a: ExtractedEdge, b: ExtractedEdge): boolean => now.get(a.from) === b.from && now.get(a.to) === b.to;
  // What has to be equal for a pair, as a key: an older arrow's is made with its ends as the newer diagram has them.
  type Rule = (e: ExtractedEdge, from: string, to: string) => unknown[];
  const rules: Array<{ key: Rule; reversed?: true }> = [
    { key: (e, from, to) => [from, to, ...Object.values(said(e)).map(unwrapped)] },
    { key: (e, from, to) => [from, to, e.element] },
    { key: (e, from, to) => [from, to, unwrapped(e.label ?? '')] },
    { key: (_e, from, to) => [from, to] },
    { key: (_e, from, to) => [from, to], reversed: true }
  ];
  for (const { key, reversed } of rules) {
    const found = queues(free, e => JSON.stringify(key(e, e.from, e.to)));
    for (const edge of before.edges) {
      if (edges.has(edge)) continue;
      const [from, to] = [now.get(edge.from), now.get(edge.to)];
      if (from === undefined || to === undefined) continue;
      const other = found.get(JSON.stringify(reversed ? key(edge, to, from) : key(edge, from, to)))?.shift();
      if (other) { edges.set(edge, other); free.delete(other); }
    }
  }

  const [marksBefore, marksAfter] = [new Map<string, Mark>(), new Map<string, Mark>()];
  const mark = (marks: Map<string, Mark>, ids: readonly string[], as: Mark): void => { for (const id of ids) marks.set(id, as); };
  const changed: Comparison['changed'] = [];

  // Reversed so that the first of any repeated ids wins.
  const [inBefore, inAfter] = [beforeElements, afterElements].map(elements => new Map([...elements].reverse().map(e => [e.id, e]))) as [Map<string, ServerElement>, Map<string, ServerElement>];
  for (const [old, node] of nodes) {
    const differs: Comparison['changed'] = [];
    if (!reads(old.label, node.label)) differs.push({ name: old.label || old.id, what: 'label', before: old.label, after: node.label });
    const [hue, newHue] = [colourOf(old, inBefore), colourOf(node, inAfter)];
    if (hue !== newHue) differs.push({ name: node.label || node.id, what: 'colour', before: hue, after: newHue });
    if (cites(old.evidence) !== cites(node.evidence)) differs.push({ name: node.label || node.id, what: 'evidence', before: cites(old.evidence), after: cites(node.evidence) });
    if (old.kind !== node.kind) differs.push({ name: node.label || node.id, what: 'kind', before: old.kind, after: node.kind });
    if (old.number !== node.number) differs.push({ name: node.label || node.id, what: 'number', before: String(old.number ?? ''), after: String(node.number ?? '') });
    for (const what of ['start', 'days'] as const) {
      if (old[what] !== node[what]) differs.push({ name: node.label || node.id, what, before: String(old[what] ?? ''), after: String(node[what] ?? '') });
    }
    const [was, is] = [old.body ?? [], node.body ?? []];
    const [gone, came] = [was.filter(line => !is.includes(line)), is.filter(line => !was.includes(line))];
    if (gone.length || came.length) differs.push({ name: node.label || node.id, what: 'rows', before: gone.join('\n'), after: came.join('\n') });
    if (!differs.length) continue;
    changed.push(...differs);
    mark(marksBefore, drawnWith(old), 'changed');
    mark(marksAfter, drawnWith(node), 'changed');
    const [oldRows, newRows] = [rowTexts(old, beforeElements, inBefore), rowTexts(node, afterElements, inAfter)];
    for (const [column, text] of oldRows) mark(marksBefore, [old.columns![column]!], !newRows.has(column) ? 'removed' : newRows.get(column) === text ? 'kept' : 'changed');
    for (const [column, text] of newRows) mark(marksAfter, [node.columns![column]!], !oldRows.has(column) ? 'added' : oldRows.get(column) === text ? 'kept' : 'changed');
  }

  for (const [old, edge] of edges) {
    const differs: Comparison['changed'] = Object.entries(said(old))
      .filter(([what, value]) => !reads(said(edge)[what]!, value))
      .map(([what, value]) => ({ name: edgeName(nameBefore, old), what, before: value, after: said(edge)[what]! }));
    if (!sameWay(old, edge)) differs.push({ name: edgeName(nameBefore, old), what: 'direction', before: edgeName(nameBefore, old), after: edgeName(nameAfter, edge) });
    if (!differs.length) continue;
    changed.push(...differs);
    mark(marksBefore, [old.element], 'changed');
    mark(marksAfter, [edge.element], 'changed');
  }

  const [membersBefore, membersAfter] = [membersIn(before, nameBefore), membersIn(after, nameAfter)];
  const regrouped: Array<[ExtractedDiagram['groups'][number], ExtractedDiagram['groups'][number]]> = [];
  for (const [old, group] of groups) {
    const differs: Comparison['changed'] = [];
    if (!reads(old.label, group.label)) differs.push({ name: short(old.label), what: 'label', before: short(old.label), after: short(group.label) });
    const is = new Set(group.nodes);
    if (old.nodes.length !== group.nodes.length || old.nodes.some(id => !is.has(now.get(id)!))) {
      differs.push({ name: short(old.label), what: 'members', before: membersBefore(old.nodes), after: membersAfter(group.nodes) });
    }
    if (!differs.length) continue;
    changed.push(...differs);
    regrouped.push([old, group]);
  }
  markGroups(marksBefore, regrouped.map(([old]) => old), 'changed');
  markGroups(marksAfter, regrouped.map(([, group]) => group), 'changed');

  const gone = {
    nodes: before.nodes.filter(n => !nodes.has(n)),
    edges: before.edges.filter(e => !edges.has(e)),
    groups: before.groups.filter(g => !groups.has(g))
  };
  const [keptNodes, keptGroups] = [new Set(nodes.values()), new Set(groups.values())];
  const came = {
    nodes: after.nodes.filter(n => !keptNodes.has(n)),
    edges: [...free],
    groups: after.groups.filter(g => !keptGroups.has(g))
  };
  mark(marksBefore, [...gone.nodes.flatMap(drawnWith), ...gone.edges.map(e => e.element)], 'removed');
  mark(marksAfter, [...came.nodes.flatMap(drawnWith), ...came.edges.map(e => e.element)], 'added');
  markGroups(marksBefore, gone.groups, 'removed');
  markGroups(marksAfter, came.groups, 'added');

  const listed = (nameOf: (id: string) => string, of: typeof gone) => ({
    nodes: of.nodes.map(n => n.label || n.id),
    edges: of.edges.map(e => edgeName(nameOf, e)),
    groups: of.groups.map(g => short(g.label || g.id))
  });
  const [added, removed] = [listed(nameAfter, came), listed(nameBefore, gone)];
  const same = [...Object.values(added), ...Object.values(removed), changed].every(list => list.length === 0);
  const warnings = [...new Set([...before.warnings, ...after.warnings])];
  let scenes: MarkedScenes = { before: marked(beforeElements, marksBefore), after: marked(afterElements, marksAfter) };
  const keep = options.focus ? nearChanges([
    { diagram: before, marks: marksBefore, idOf: id => now.get(id) ?? id, byId: inBefore },
    { diagram: after, marks: marksAfter, idOf: id => id, byId: inAfter }
  ], options.around ?? 0) : undefined;
  if (keep) {
    const [was, is] = squeezed([scenes.before, scenes.after].map((scene, i) => scene.filter(e => ownersOf(e).some(id => keep[i]!.has(id)))));
    scenes = { before: was!, after: is! };
  }
  return { comparison: { same, added, removed, changed, ...(warnings.length ? { warnings } : {}) }, scenes };
}
