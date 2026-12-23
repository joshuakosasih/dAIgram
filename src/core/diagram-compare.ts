import type { ServerElement } from '../types.js';
import { PALETTE } from './diagram-layout.js';
import type { Evidence } from './evidence.js';
import { isShapeKind } from './shapes.js';
import { extractDiagram, type ExtractedDiagram, type ExtractedEdge, type ExtractedNode } from './diagram-extract.js';
import { norm } from './links.js';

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

function marked(elements: readonly ServerElement[], marks: ReadonlyMap<string, Mark>): ServerElement[] {
  const markOf = (e: ServerElement): Mark | undefined => {
    const shapeGroup = (e.groupIds as string[] | undefined)?.find(g => g.endsWith(':shape'))?.slice(0, -':shape'.length);
    const owners = [e.id, e.containerId, shapeGroup, e.customData?.subtextOf];
    return owners.map(id => marks.get(id as string)).find(Boolean);
  };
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
function rowTexts(node: ExtractedNode, elements: readonly ServerElement[]): Map<string, string> {
  const textIn = (id: string): string => {
    const own = elements.find(e => e.id === id) as (ServerElement & { label?: { text?: string } }) | undefined;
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
  for (const a of before) join(a, after.find(b => !taken.has(b) && b.id === a.id));
  for (const a of before) {
    if (pairs.has(a)) continue;
    const named = after.filter(b => !taken.has(b) && norm(name(b)) === norm(name(a)));
    if (named.length === 1) join(a, named[0]);
  }
  return pairs;
}

/** What an arrow says besides the two things it joins. */
function said(edge: ExtractedEdge): Record<string, string> {
  return {
    label: edge.label ?? '',
    evidence: cites(edge.evidence),
    style: edge.style ?? 'solid',
    heads: [edge.both ? 'both ends' : '', edge.heads?.from ?? '', edge.heads?.to ?? ''].filter(Boolean).join(' '),
    cardinality: edge.cardinality ? `${edge.cardinality.from ?? ''} to ${edge.cardinality.to ?? ''}` : '',
    column: edge.fromColumn || edge.toColumn ? `${edge.fromColumn ?? 'the table'} to ${edge.toColumn ?? 'the table'}` : ''
  };
}
/** The editor keeps a label's line wraps in its text, which are not a change; its letter case and numbering are. */
const reads = (a: string, b: string): boolean => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
const alike = (a: ExtractedEdge, b: ExtractedEdge): boolean => Object.entries(said(a)).every(([what, value]) => reads(said(b)[what]!, value));

/** A group's outline and its title. */
function framed(elements: readonly ServerElement[], group: ExtractedDiagram['groups'][number]): string[] {
  const title = elements.filter(e => {
    const intent = (e.customData as { intent?: { part?: string; group?: string } } | undefined)?.intent;
    return intent?.part === 'label' && intent.group === group.id;
  });
  return [group.element, ...title.map(e => e.id)];
}

/** A node's colour, by name: the box of a cylinder or a cloud is not drawn, and a card's colour is in its title bar. */
function colourOf(node: ExtractedNode, elements: readonly ServerElement[]): string {
  // A cylinder or a cloud is painted on its pieces; what another node holds is not its colour.
  const painted = elements.find(e => e.id === (node.parts?.header ?? (isShapeKind(node.kind) ? node.contents?.[0] : undefined) ?? node.element));
  const stroke = String(painted?.strokeColor ?? '');
  return Object.entries(PALETTE).find(([, colour]) => colour.stroke === stroke)?.[0] ?? stroke;
}

/** What evidence says, without the commit, which moves on while the lines it points at stay. */
const cites = (e: Evidence | undefined): string => (e ? [e.grade, e.file, e.lines?.join('-'), e.symbol, e.quote].filter(Boolean).join(' ') : '');

/** What changed from one scene's diagram to another's. */
export function compareDiagrams(beforeElements: readonly ServerElement[], afterElements: readonly ServerElement[]): { comparison: Comparison; scenes: MarkedScenes } {
  const [before, after] = [extractDiagram(beforeElements), extractDiagram(afterElements)];
  const nodes = pair(before.nodes, after.nodes, n => n.label);
  const groups = pair(before.groups, after.groups, g => g.label);
  // The older diagram's ids as the newer one has them.
  const now = new Map([...nodes, ...groups].map(([a, b]) => [a.id, b.id]));
  const nameIn = (diagram: ExtractedDiagram, id: string): string => diagram.nodes.find(n => n.id === id)?.label || diagram.groups.find(g => g.id === id)?.label || id;
  const edgeName = (diagram: ExtractedDiagram, e: ExtractedEdge): string => `${nameIn(diagram, e.from)} → ${nameIn(diagram, e.to)}`;

  // Arrows that say the same are paired first, so one that changed is not mistaken for a neighbour that did not.
  const edges = new Map<ExtractedEdge, ExtractedEdge>();
  const free = new Set(after.edges);
  const sameWay = (a: ExtractedEdge, b: ExtractedEdge): boolean => now.get(a.from) === b.from && now.get(a.to) === b.to;
  const otherWay = (a: ExtractedEdge, b: ExtractedEdge): boolean => now.get(a.from) === b.to && now.get(a.to) === b.from;
  const rules: Array<(a: ExtractedEdge, b: ExtractedEdge) => boolean> = [
    (a, b) => sameWay(a, b) && alike(a, b),
    (a, b) => sameWay(a, b) && a.element === b.element,
    (a, b) => sameWay(a, b) && reads(a.label ?? '', b.label ?? ''),
    sameWay,
    otherWay
  ];
  for (const rule of rules) {
    for (const edge of before.edges) {
      if (edges.has(edge)) continue;
      const found = [...free].find(other => rule(edge, other));
      if (found) { edges.set(edge, found); free.delete(found); }
    }
  }

  const [marksBefore, marksAfter] = [new Map<string, Mark>(), new Map<string, Mark>()];
  const mark = (marks: Map<string, Mark>, ids: readonly string[], as: Mark): void => { for (const id of ids) marks.set(id, as); };
  const changed: Comparison['changed'] = [];

  for (const [old, node] of nodes) {
    const differs: Comparison['changed'] = [];
    if (!reads(old.label, node.label)) differs.push({ name: old.label || old.id, what: 'label', before: old.label, after: node.label });
    const [hue, newHue] = [colourOf(old, beforeElements), colourOf(node, afterElements)];
    if (hue !== newHue) differs.push({ name: node.label || node.id, what: 'colour', before: hue, after: newHue });
    if (cites(old.evidence) !== cites(node.evidence)) differs.push({ name: node.label || node.id, what: 'evidence', before: cites(old.evidence), after: cites(node.evidence) });
    if (old.kind !== node.kind) differs.push({ name: node.label || node.id, what: 'kind', before: old.kind, after: node.kind });
    if (old.number !== node.number) differs.push({ name: node.label || node.id, what: 'number', before: String(old.number ?? ''), after: String(node.number ?? '') });
    const [was, is] = [old.body ?? [], node.body ?? []];
    const [gone, came] = [was.filter(line => !is.includes(line)), is.filter(line => !was.includes(line))];
    if (gone.length || came.length) differs.push({ name: node.label || node.id, what: 'rows', before: gone.join('\n'), after: came.join('\n') });
    if (!differs.length) continue;
    changed.push(...differs);
    mark(marksBefore, drawnWith(old), 'changed');
    mark(marksAfter, drawnWith(node), 'changed');
    const [oldRows, newRows] = [rowTexts(old, beforeElements), rowTexts(node, afterElements)];
    for (const [column, text] of oldRows) mark(marksBefore, [old.columns![column]!], !newRows.has(column) ? 'removed' : newRows.get(column) === text ? 'kept' : 'changed');
    for (const [column, text] of newRows) mark(marksAfter, [node.columns![column]!], !oldRows.has(column) ? 'added' : oldRows.get(column) === text ? 'kept' : 'changed');
  }

  for (const [old, edge] of edges) {
    const differs: Comparison['changed'] = Object.entries(said(old))
      .filter(([what, value]) => !reads(said(edge)[what]!, value))
      .map(([what, value]) => ({ name: edgeName(before, old), what, before: value, after: said(edge)[what]! }));
    if (!sameWay(old, edge)) differs.push({ name: edgeName(before, old), what: 'direction', before: edgeName(before, old), after: edgeName(after, edge) });
    if (!differs.length) continue;
    changed.push(...differs);
    mark(marksBefore, [old.element], 'changed');
    mark(marksAfter, [edge.element], 'changed');
  }

  for (const [old, group] of groups) {
    const members = (diagram: ExtractedDiagram, ids: readonly string[]): string => ids.map(id => nameIn(diagram, id)).sort().join(', ');
    const differs: Comparison['changed'] = [];
    if (!reads(old.label, group.label)) differs.push({ name: old.label, what: 'label', before: old.label, after: group.label });
    const kept = old.nodes.map(id => now.get(id));
    if (kept.length !== group.nodes.length || kept.some(id => !id || !group.nodes.includes(id))) {
      differs.push({ name: old.label, what: 'members', before: members(before, old.nodes), after: members(after, group.nodes) });
    }
    if (!differs.length) continue;
    changed.push(...differs);
    mark(marksBefore, framed(beforeElements, old), 'changed');
    mark(marksAfter, framed(afterElements, group), 'changed');
  }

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
  mark(marksBefore, [...gone.nodes.flatMap(drawnWith), ...gone.edges.map(e => e.element), ...gone.groups.flatMap(g => framed(beforeElements, g))], 'removed');
  mark(marksAfter, [...came.nodes.flatMap(drawnWith), ...came.edges.map(e => e.element), ...came.groups.flatMap(g => framed(afterElements, g))], 'added');

  const listed = (diagram: ExtractedDiagram, of: typeof gone) => ({
    nodes: of.nodes.map(n => n.label || n.id),
    edges: of.edges.map(e => edgeName(diagram, e)),
    groups: of.groups.map(g => g.label || g.id)
  });
  const [added, removed] = [listed(after, came), listed(before, gone)];
  const same = [...Object.values(added), ...Object.values(removed), changed].every(list => list.length === 0);
  const warnings = [...new Set([...before.warnings, ...after.warnings])];
  return { comparison: { same, added, removed, changed, ...(warnings.length ? { warnings } : {}) }, scenes: { before: marked(beforeElements, marksBefore), after: marked(afterElements, marksAfter) } };
}
