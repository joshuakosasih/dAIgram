import type { ServerElement } from '../types.js';
import { diffDiagram, extractDiagram, type ExtractedDiagram, type ExtractedNode } from './diagram-extract.js';
import { norm } from './links.js';

export interface Comparison {
  same: boolean;
  added: { nodes: string[]; edges: string[] };
  removed: { nodes: string[]; edges: string[] };
  /** What a node or an arrow that is in both says differently; `rows` lists a card's lines that went (-) and came (+). */
  changed: Array<{ name: string; what: string; before: string; after: string }>;
}

/** The two scenes redrawn to be looked at side by side: what differs is coloured, the rest is faded. */
export interface MarkedScenes { before: ServerElement[]; after: ServerElement[] }

/** `kept`: a row that stayed, in a table that changed: not coloured and not faded. */
type Mark = 'added' | 'removed' | 'changed' | 'kept';
const COLOURS: Record<Exclude<Mark, 'kept'>, { strokeColor: string; backgroundColor: string }> = {
  added: { strokeColor: '#2f9e44', backgroundColor: '#b2f2bb' },
  removed: { strokeColor: '#e03131', backgroundColor: '#ffc9c9' },
  changed: { strokeColor: '#e8590c', backgroundColor: '#ffd8a8' }
};
const FADED = 35;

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
    return { ...e, opacity: 100, ...(e.strokeColor === 'transparent' ? {} : { strokeColor }), ...(painted ? { backgroundColor } : {}) };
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

/** What changed from one scene's diagram to another's. Nodes are matched by id, then by label. */
export function compareDiagrams(beforeElements: readonly ServerElement[], afterElements: readonly ServerElement[]): { comparison: Comparison; scenes: MarkedScenes } {
  const [before, after] = [extractDiagram(beforeElements), extractDiagram(afterElements)];
  const diff = diffDiagram(after, {
    nodes: before.nodes.map(({ id, label, kind }) => ({ id, label, kind })),
    edges: before.edges.map(({ from, to, label, style, cardinality, fromColumn, toColumn }) => ({ from, to, label: label ?? '', style, cardinality, fromColumn, toColumn })),
    groups: before.groups.map(({ id, label, nodes }) => ({ id, label, nodes }))
  });

  const nodeIn = (diagram: ExtractedDiagram, id: string): ExtractedNode | undefined => diagram.nodes.find(n => n.id === id);
  const matchOf = (old: ExtractedNode): ExtractedNode | undefined => nodeIn(after, old.id) ?? after.nodes.find(n => norm(n.label) === norm(old.label));
  const nameIn = (diagram: ExtractedDiagram, id: string): string => nodeIn(diagram, id)?.label || diagram.groups.find(g => g.id === id)?.label || id;
  const edgeName = (diagram: ExtractedDiagram, from: string, to: string): string => `${nameIn(diagram, from)} → ${nameIn(diagram, to)}`;

  const [marksBefore, marksAfter] = [new Map<string, Mark>(), new Map<string, Mark>()];
  const mark = (marks: Map<string, Mark>, ids: readonly string[], as: Mark): void => { for (const id of ids) marks.set(id, as); };
  const markNode = (id: string, as: Mark, diagram: ExtractedDiagram, marks: Map<string, Mark>): void => {
    const node = nodeIn(diagram, id);
    if (node) mark(marks, drawnWith(node), as);
  };
  /** Marks a changed node or arrow on both sides; `from`, `to` are ids of the older diagram. */
  const markChangedEdge = (from: string, to: string): void => {
    const ends = [from, to].map(id => { const old = nodeIn(before, id); return old ? matchOf(old)?.id : id; });
    mark(marksBefore, before.edges.filter(e => e.from === from && e.to === to).map(e => e.element), 'changed');
    mark(marksAfter, after.edges.filter(e => (e.from === ends[0] && e.to === ends[1]) || (e.from === ends[1] && e.to === ends[0])).map(e => e.element), 'changed');
  };

  const changed: Comparison['changed'] = [];
  for (const { id, what, defined, canvas } of diff.changedNodes) {
    const old = nodeIn(before, id)!;
    changed.push({ name: old.label || id, what, before: defined, after: canvas });
    mark(marksBefore, drawnWith(old), 'changed');
    const now = matchOf(old);
    if (now) mark(marksAfter, drawnWith(now), 'changed');
  }
  for (const old of before.nodes) {
    const now = matchOf(old);
    if (!now) continue;
    const [was, is] = [old.body ?? [], now.body ?? []];
    const [gone, came] = [was.filter(line => !is.includes(line)), is.filter(line => !was.includes(line))];
    if (!gone.length && !came.length) continue;
    changed.push({ name: now.label || now.id, what: 'rows', before: gone.join('\n'), after: came.join('\n') });
    mark(marksBefore, drawnWith(old), 'changed');
    mark(marksAfter, drawnWith(now), 'changed');
    const [oldRows, newRows] = [rowTexts(old, beforeElements), rowTexts(now, afterElements)];
    for (const [column, text] of oldRows) mark(marksBefore, [old.columns![column]!], !newRows.has(column) ? 'removed' : newRows.get(column) === text ? 'kept' : 'changed');
    for (const [column, text] of newRows) mark(marksAfter, [now.columns![column]!], !oldRows.has(column) ? 'added' : oldRows.get(column) === text ? 'kept' : 'changed');
  }
  for (const { from, to, what, defined, canvas } of diff.changedEdges) {
    changed.push({ name: edgeName(before, from, to), what, before: defined, after: canvas });
    markChangedEdge(from, to);
  }
  for (const { from, to } of diff.reversedEdges) {
    changed.push({ name: edgeName(before, from, to), what: 'direction', before: edgeName(before, from, to), after: edgeName(before, to, from) });
    markChangedEdge(from, to);
  }

  for (const node of diff.missingNodes) markNode(node.id, 'removed', before, marksBefore);
  for (const node of diff.extraNodes) markNode(node.id, 'added', after, marksAfter);
  const free = [...before.edges];
  for (const gone of diff.missingEdges) {
    const at = free.findIndex(e => e.from === gone.from && e.to === gone.to && norm(e.label) === norm(gone.label));
    if (at >= 0) mark(marksBefore, [free.splice(at, 1)[0]!.element], 'removed');
  }
  mark(marksAfter, diff.extraEdges.map(e => e.element), 'added');

  const comparison: Comparison = {
    same: false,
    added: { nodes: diff.extraNodes.map(n => n.label || n.id), edges: diff.extraEdges.map(e => edgeName(after, e.from, e.to)) },
    removed: { nodes: diff.missingNodes.map(n => n.label || n.id), edges: diff.missingEdges.map(e => edgeName(before, e.from, e.to)) },
    changed
  };
  comparison.same = [comparison.added.nodes, comparison.added.edges, comparison.removed.nodes, comparison.removed.edges, changed].every(list => list.length === 0);
  return { comparison, scenes: { before: marked(beforeElements, marksBefore), after: marked(afterElements, marksAfter) } };
}
