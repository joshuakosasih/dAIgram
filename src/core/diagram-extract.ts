import type { ServerElement } from '../types.js';
import { CARDINALITIES, isCard, wrapDecision } from './diagram-layout.js';
import type { Cardinality, EdgeCardinality, Relation } from './diagram-layout.js';
import { LEFT_SYMBOL, RIGHT_SYMBOL } from './mermaid-er.js';
import { arrowEnds } from './layout-check.js';
import { DAY, isoDay } from './gantt-layout.js';
import { centreIn } from './diagram-update.js';
import { linkedElement, norm } from './links.js';
import { EvidenceSchema, type Evidence } from './evidence.js';

// The Intent of a canvas, read back from its elements. A record in customData.intent only adds meaning; what an arrow joins
// always comes from its binding, and an element with no record is inferred from its shape.

const SHAPES = new Set(['rectangle', 'diamond', 'ellipse']);
const DIAMONDS = new Set(['diamond', 'diamond_outline']);
const PLAIN_HEADS = new Set(['arrow', 'triangle']);
// What the Mermaid converter writes for an ER end; an arrow drawn by layout_diagram records its own in customData.intent.
const CONVERTED_CARDINALITY: Record<string, Cardinality> = { cardinality_one: 'one', cardinality_exactly_one: 'one', cardinality_zero_or_one: 'zero-or-one', cardinality_one_or_many: 'one-or-many', cardinality_zero_or_many: 'zero-or-many' };
const cardinalityOf = (recorded: string | undefined, head: string | null | undefined): Cardinality | undefined =>
  CARDINALITIES.find(c => c === recorded) ?? (head ? CONVERTED_CARDINALITY[head] : undefined);
const evidenceOn = (element: ServerElement): { evidence?: Evidence } => {
  const stored = EvidenceSchema.safeParse(element.customData?.evidence);
  return stored.success ? { evidence: stored.data } : {};
};
// A start or end marker of a state diagram is a small ellipse with no text.
const MARKER_SIZE = 40;

interface Intent { chart?: string; lane?: string; section?: string; from?: string; ppd?: string; id?: string; label?: string; kind?: string; part?: string; group?: string; column?: string; cardinalityFrom?: string; cardinalityTo?: string; relation?: string }
type Loose = ServerElement & { label?: { text?: string }; text?: string; startArrowhead?: string | null; endArrowhead?: string | null; name?: string };

const intentOf = (element: ServerElement): Intent => {
  const value = element.customData?.intent;
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Intent) : {};
};

export interface ExtractedNode {
  id: string;
  label: string;
  kind: string;
  number?: number;
  /** A Gantt task's first day and length, from where its bar is. */
  start?: string;
  days?: number;
  /** A card's lines (a table's rows, a step's sections, a json example), as drawn. */
  body?: string[];
  /** The canvas element an arrow binds to. */
  element: string;
  /** Where a click with Ctrl or Cmd goes: a node's id, a frame's name, or the id of another element. */
  link?: string;
  evidence?: Evidence;
  /** What was written about it, shown in its card. */
  description?: string;
  /** The elements of a card's header and body, which go with it. */
  parts?: { header?: string; body?: string };
  /** The id of the free text a label was read from, when the shape has no text of its own: a rename changes this text. */
  labelElement?: string;
  /** The row shape of each column of a table drawn with its columns as shapes, by the column's name. */
  columns?: Record<string, string>;
  /** What else is drawn inside the node (a class's dividers and member lines), which goes with it. */
  contents?: string[];
  /** A participant's lifeline and the ports on it, where its messages land. */
  lifeline?: string[];
  frame?: string;
}
export interface ExtractedEdge {
  from: string; to: string; label?: string; style?: 'dashed' | 'dotted'; both?: boolean; element: string;
  /** An arrowhead that is more than a plain arrow (a class diagram's inheritance triangle, an ER end), by the end it is on. */
  heads?: { from?: string; to?: string };
  /** How many of the node at each end take part (an ER relationship). */
  cardinality?: EdgeCardinality;
  /** A UML relation, told by the arrowheads. */
  relation?: Relation;
  /** The column of the table at each end, when the arrow joins a row and not the table. */
  fromColumn?: string; toColumn?: string;
  evidence?: Evidence;
}
/** `nodes` are all the nodes it holds, those of the groups inside it too; `parent` is the group round it. */
export interface ExtractedGroup { id: string; label: string; nodes: string[]; element: string; title?: string; parent?: string }
export interface ExtractedDiagram {
  /** A sequence diagram has participants and its edges are messages, in order from the top; an ER diagram's edges all have a cardinality. */
  type: 'flow' | 'sequence' | 'er' | 'swimlane' | 'gantt';
  nodes: ExtractedNode[];
  edges: ExtractedEdge[];
  groups: ExtractedGroup[];
  /** Text on the canvas that is not a label: notes, titles, annotations. */
  notes: Array<{ id: string; text: string }>;
  /** Things that were left out of the diagram, and why. */
  warnings: string[];
  direction: 'down' | 'right';
}

const slug = (id: string): string => id.replace(/[^A-Za-z0-9_.-]/g, '-').replace(/^-+|-+$/g, '') || 'node';

const inferKind = (shape: ServerElement): string => (shape.type === 'diamond' ? 'decision' : shape.type === 'ellipse' ? 'terminator' : 'box');

const midY = (element: ServerElement): number => element.y + (element.height ?? 0) / 2;
const area = (element: ServerElement): number => (element.width ?? 0) * (element.height ?? 0);

const box = (element: ServerElement): { x0: number; y0: number; x1: number; y1: number } =>
  ({ x0: element.x, y0: element.y, x1: element.x + (element.width ?? 0), y1: element.y + (element.height ?? 0) });

export function extractDiagram(all: readonly ServerElement[]): ExtractedDiagram {
  const elements = all.filter(e => !e.isDeleted) as Loose[];
  const warnings: string[] = [];
  const boundText = new Map<string, Loose>();
  for (const element of elements) if (element.type === 'text' && element.containerId) boundText.set(element.containerId, element);
  // A bound text's `text` has the line breaks the editor wrapped it with; `originalText` is what was typed. One left behind
  // by an update of `text` alone differs in more than its spacing.
  const typed = (bound: ServerElement | undefined): string | undefined => {
    const [shown, original] = [bound?.text, bound?.originalText];
    return typeof original === 'string' && original.replace(/\s/g, '') === String(shown).replace(/\s/g, '') ? original : shown;
  };
  const textOf = (element: Loose): string => {
    const text = String(typed(boundText.get(element.id)) ?? element.label?.text ?? element.text ?? '').trim();
    const given = intentOf(element).label;
    return given && text === wrapDecision(given).text ? given : text;
  };
  const frameNames = new Map(elements.filter(e => e.type === 'frame').map(e => [e.id, String(e.name ?? '')]));

  // A card's header and body, and a zone's title, are elements of their own. They belong to the card or zone that holds them,
  // not to whoever shares their id: a copy or a second drawing repeats the ids.
  const partElements = elements.filter(e => intentOf(e).part);
  const holds = (holder: ServerElement, inner: ServerElement): boolean => {
    const { x0, y0, x1, y1 } = box(holder);
    return (holder.frameId ?? null) === (inner.frameId ?? null) && centreIn({ x: inner.x, y: inner.y, width: inner.width ?? 0, height: inner.height ?? 0 }, { x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
  };
  // Whole of `inner` lies within `holder`: for a line, whose middle can lie inside a shape that it only crosses.
  const encloses = (holder: ServerElement, inner: ServerElement): boolean => {
    const [a, b] = [box(holder), box(inner)];
    return (holder.frameId ?? null) === (inner.frameId ?? null) && b.x0 >= a.x0 - 1 && b.y0 >= a.y0 - 1 && b.x1 <= a.x1 + 1 && b.y1 <= a.y1 + 1;
  };
  const partOf = (holder: Loose, part: string, key: 'id' | 'group'): Loose | undefined =>
    partElements.find(p => intentOf(p).part === part && intentOf(p)[key] === intentOf(holder)[key] && holds(holder, p));

  const taken = new Set<string>();
  const unique = (wanted: string): string => {
    let id = wanted;
    for (let n = 2; taken.has(id); n++) id = `${wanted}-${n}`;
    taken.add(id);
    return id;
  };

  const arrowStarts = new Set<string>();
  const arrowStops = new Set<string>();
  for (const arrow of elements) {
    if (arrow.type !== 'arrow') continue;
    const [start, end] = arrowEnds(arrow);
    if (start) arrowStarts.add(start);
    if (end) arrowStops.add(end);
  }
  const isMarker = (e: Loose): boolean => e.type === 'ellipse' && !textOf(e) && (e.width ?? 0) <= MARKER_SIZE && (e.height ?? 0) <= MARKER_SIZE;
  const markers = elements.filter(isMarker);

  const nodes: ExtractedNode[] = [];
  const nodeOfElement = new Map<string, string>();
  const zones: Loose[] = [];
  const notes: ExtractedDiagram['notes'] = [];
  const loose: Loose[] = [];

  for (const element of elements) {
    const intent = intentOf(element);
    if (intent.part) continue;
    if (SHAPES.has(element.type) && intent.group) { zones.push(element); continue; }
    if (element.type === 'text') {
      if (!element.containerId && String(element.text ?? '').trim()) loose.push(element);
      continue;
    }
    if (!SHAPES.has(element.type)) continue;

    // The end marker is two ellipses, one inside the other, and only the outer one has the arrow.
    if (isMarker(element) && !arrowStarts.has(element.id) && !arrowStops.has(element.id) && markers.some(m => m !== element && holds(m, element))) continue;
    const kind = intent.kind ?? inferKind(element);
    const card = isCard(kind) ? { header: partOf(element, 'header', 'id'), body: partOf(element, 'body', 'id') } : undefined;
    let label = card?.header ? textOf(card.header) : textOf(element);
    const [starts, stops] = [arrowStarts.has(element.id), arrowStops.has(element.id)];
    const marker = isMarker(element) && starts !== stops ? (starts ? 'start' : 'end') : undefined;
    let number: number | undefined;
    if (kind === 'step') {
      const numbered = /^(\d+)\.\s+(.*)$/s.exec(label);
      if (numbered) { number = Number(numbered[1]); label = numbered[2]!; }
    }
    const body = card?.body?.text ? String(card.body.text).split('\n') : undefined;
    const node: ExtractedNode = {
      id: unique(slug(intent.id ?? marker ?? element.id)),
      label, kind,
      ...(number === undefined ? {} : { number }),
      ...(body ? { body } : {}),
      element: element.id,
      ...evidenceOn(element),
      ...(typeof element.customData?.description === 'string' && element.customData.description ? { description: element.customData.description } : {}),
      ...(card && (card.header || card.body) ? { parts: { ...(card.header ? { header: card.header.id } : {}), ...(card.body ? { body: card.body.id } : {}) } } : {}),
      ...(element.frameId && frameNames.has(element.frameId) ? { frame: frameNames.get(element.frameId)! } : {})
    };
    nodes.push(node);
    nodeOfElement.set(element.id, node.id);
    if (card?.header) nodeOfElement.set(card.header.id, node.id);
  }

  // A link is read as what it points at, so it can be given back as it was written.
  for (const node of nodes) {
    const target = linkedElement(elements.find(e => e.id === node.element)?.link);
    if (target) node.link = nodes.find(n => n.element === target)?.id ?? frameNames.get(target) ?? target;
  }

  // A message lands on a lifeline, or on a port on it: either stands for the participant it is grouped with.
  const byElement = new Map(elements.map(e => [e.id, e]));
  const participants = nodes.filter(node => node.kind === 'participant');
  for (const landing of elements.filter(e => intentOf(e).part === 'lifeline' || intentOf(e).part === 'port')) {
    const lane = landing.groupIds?.[0];
    // Ungrouped, it is still known by the participant id it carries, as long as only one participant has it.
    const named = participants.filter(node => intentOf(byElement.get(node.element)!).id === intentOf(landing).id);
    const owner = (lane && participants.find(node => byElement.get(node.element)?.groupIds?.includes(lane))) || (named.length === 1 ? named[0] : undefined);
    if (owner) {
      nodeOfElement.set(landing.id, owner.id);
      (owner.lifeline ??= []).push(landing.id);
    }
  }

  // Text written inside a shape (a class's members, an ER table's rows) is that shape's body; texts on one line make one row.
  // Text on a card, which has its body already, stays a note rather than going to the shape behind the card.
  const innermost = (inner: ServerElement, inside: (holder: ServerElement, inner: ServerElement) => boolean): ExtractedNode | undefined => {
    let found: ExtractedNode | undefined;
    for (const node of nodes) {
      if (inside(byElement.get(node.element)!, inner) && (!found || area(byElement.get(node.element)!) < area(byElement.get(found.element)!))) found = node;
    }
    return found;
  };
  const rowsOf = new Map<ExtractedNode, Loose[]>();
  for (const text of loose) {
    const owner = innermost(text, holds);
    if (owner && !owner.body) rowsOf.set(owner, [...(rowsOf.get(owner) ?? []), text]);
    else notes.push({ id: text.id, text: String(text.text).trim() });
  }
  // A shape drawn as several elements (a cylinder, a cloud) has the others grouped with its box: they go with the node.
  for (const element of elements) {
    if (intentOf(element).part !== 'shape') continue;
    // Its own lane is the first group id: a person who groups several shapes adds an outer one after it.
    const owner = nodes.find(node => { const lane = byElement.get(node.element)?.groupIds?.[0]; return lane !== undefined && lane === element.groupIds?.[0]; });
    if (owner) {
      (owner.contents ??= []).push(element.id);
      // An arrow drawn by hand to the lid of a cylinder, or a person's head, is bound to that piece: it joins the shape.
      nodeOfElement.set(element.id, owner.id);
    }
  }
  for (const element of elements) {
    const intent = intentOf(element);
    if (intent.part || intent.group || nodeOfElement.has(element.id) || (element.type !== 'line' && !SHAPES.has(element.type))) continue;
    const owner = innermost(element, encloses);
    if (owner) (owner.contents ??= []).push(element.id);
  }
  for (const [node, texts] of rowsOf) {
    const rows: Loose[][] = [];
    for (const text of [...texts].sort((a, b) => a.y - b.y || a.x - b.x)) {
      const row = rows.at(-1);
      if (row && Math.abs(midY(text) - midY(row[0]!)) < (row[0]!.height ?? 0) / 2) row.push(text);
      else rows.push([text]);
    }
    const lines = rows.map(row => row.sort((a, b) => a.x - b.x).map(t => String(t.text).trim()).join(' '));
    // A box with no label of its own is named by its first line, when that is one piece of text.
    if (!node.label && rows[0]!.length === 1) { node.label = lines.shift()!; node.labelElement = rows[0]![0]!.id; }
    if (lines.length) node.body = lines;
    (node.contents ??= []).push(...texts.map(t => t.id));
  }
  for (const node of nodes) {
    if (!['start', 'end', 'task', 'milestone'].includes(node.kind) && !node.label && !node.body && !isMarker(byElement.get(node.element) as Loose)) warnings.push(`The ${byElement.get(node.element)!.type} ${node.element} has no text, so it is a node with an empty label`);
  }

  // A row of a table drawn with its columns as shapes stands for its table; its text is one line of the table's body.
  const columnOfRow = new Map<string, string>();
  const rowsOfNode = new Map<ExtractedNode, Loose[]>();
  for (const row of elements.filter(e => intentOf(e).part === 'row')) {
    const owner = nodes.find(node => intentOf(byElement.get(node.element)!).id === intentOf(row).id && holds(byElement.get(node.element)!, row));
    if (!owner) continue;
    const column = intentOf(row).column ?? '';
    nodeOfElement.set(row.id, owner.id);
    columnOfRow.set(row.id, column);
    // Two rows with one name: the column is the first, and both stay in the body.
    (owner.columns ??= {})[column] ??= row.id;
    (owner.contents ??= []).push(row.id);
    (rowsOfNode.get(owner) ?? rowsOfNode.set(owner, []).get(owner)!).push(row);
  }
  for (const [node, rows] of rowsOfNode) node.body = rows.sort((a, b) => a.y - b.y).map(row => textOf(row).replace(/\s+/g, ' '));

  const edges: ExtractedEdge[] = [];
  // Two drawings, or a copy, repeat a group's id: each zone gets one of its own.
  const takenGroups = new Set<string>();
  const groupOfZone = new Map(zones.map(zone => {
    const own = intentOf(zone).group!;
    let id = own;
    for (let n = 2; takenGroups.has(id); n++) id = `${own}-${n}`;
    takenGroups.add(id);
    return [zone.id, id];
  }));
  // An arrow can end at a group's frame: that end is the group's id.
  const endOf = (shape: string | null | undefined): string | undefined => (shape ? nodeOfElement.get(shape) ?? groupOfZone.get(shape) : undefined);
  for (const arrow of elements) {
    if (arrow.type !== 'arrow') continue;
    const [start, end] = arrowEnds(arrow);
    const [from, to] = [endOf(start), endOf(end)];
    if (!from || !to) {
      const missing = !start || !end ? `is not attached at its ${!start && !end ? 'start or end' : !start ? 'start' : 'end'}` : 'joins something that is not a node';
      warnings.push(`The arrow ${arrow.id} ${missing}, so it is not an edge`);
      continue;
    }
    const heads = { start: !!arrow.startArrowhead, end: !!arrow.endArrowhead };
    const label = textOf(arrow);
    const recorded = intentOf(arrow);
    // An ER end with a cardinality at one end only is not a reversed arrow: its head is not an arrowhead.
    const crowsFeet = !!(recorded.cardinalityFrom || recorded.cardinalityTo) || [arrow.startArrowhead, arrow.endArrowhead].some(head => head && /^(crowfoot|cardinality)_/.test(head));
    // A diamond marks the whole, which is where the edge comes from, so it does not turn an arrow round as a plain head does.
    const reversed = !crowsFeet && ((heads.start && !heads.end && !DIAMONDS.has(arrow.startArrowhead!)) || (!heads.start && DIAMONDS.has(arrow.endArrowhead ?? '')));
    const [startColumn, endColumn] = [start && columnOfRow.get(start), end && columnOfRow.get(end)];
    const [fromColumn, toColumn] = reversed ? [endColumn, startColumn] : [startColumn, endColumn];
    const columns = { ...(fromColumn ? { fromColumn } : {}), ...(toColumn ? { toColumn } : {}) };
    const [fromHead, toHead] = reversed ? [arrow.endArrowhead, arrow.startArrowhead] : [arrow.startArrowhead, arrow.endArrowhead];
    const [fromCardinality, toCardinality] = reversed
      ? [cardinalityOf(recorded.cardinalityTo, fromHead), cardinalityOf(recorded.cardinalityFrom, toHead)]
      : [cardinalityOf(recorded.cardinalityFrom, fromHead), cardinalityOf(recorded.cardinalityTo, toHead)];
    const cardinality = { ...(fromCardinality ? { from: fromCardinality } : {}), ...(toCardinality ? { to: toCardinality } : {}) };
    // The heads say what relation is drawn now; the record only tells apart the two that share a head.
    const meant = recorded.relation === 'inheritance' || recorded.relation === 'implementation' ? recorded.relation : undefined;
    const relation: Relation | undefined = toHead === 'triangle_outline' ? meant ?? (arrow.strokeStyle === 'dashed' || arrow.strokeStyle === 'dotted' ? 'implementation' : 'inheritance')
      : fromHead === 'diamond' ? 'composition' : fromHead === 'diamond_outline' ? 'aggregation' : undefined;
    const special = { ...(fromHead && !PLAIN_HEADS.has(fromHead) ? { from: fromHead } : {}), ...(toHead && !PLAIN_HEADS.has(toHead) ? { to: toHead } : {}) };
    edges.push({
      ...(reversed ? { from: to, to: from } : { from, to }),
      ...columns,
      ...(label ? { label } : {}),
      ...(arrow.strokeStyle === 'dashed' || arrow.strokeStyle === 'dotted' ? { style: arrow.strokeStyle } : {}),
      ...(heads.start && heads.end && !Object.keys(cardinality).length && !relation ? { both: true } : {}),
      ...(relation ? { relation } : {}),
      ...(Object.keys(special).length ? { heads: special } : {}),
      ...(Object.keys(cardinality).length ? { cardinality } : {}),
      ...evidenceOn(arrow),
      element: arrow.id
    });
  }

  // Shapes that are not participants make it a flowchart, so a flowchart beside a sequence diagram keeps its own order and kinds.
  const sequence = participants.length > 0 && participants.length === nodes.length;
  if (participants.length > 0 && !sequence) warnings.push('The canvas has a sequence diagram and other shapes: pass a frame to read one of them as a sequence diagram');
  // Messages are read top to bottom: where each arrow starts, not where its box begins, since an arrow that rises has its start below its top.
  const startY = (id: string): number => { const e = byElement.get(id)!; return e.y + (e.points?.[0]?.[1] ?? 0); };
  if (sequence) edges.sort((a, b) => startY(a.element) - startY(b.element));
  const groups: ExtractedGroup[] = zones.map(zone => {
    const id = groupOfZone.get(zone.id)!;
    const members = nodes.filter(node => holds(zone, byElement.get(node.element)!)).map(node => node.id);
    const around = zones.filter(other => other !== zone && encloses(other, zone) && area(other) > area(zone)).sort((a, b) => area(a) - area(b))[0];
    const title = partOf(zone, 'label', 'group');
    return { id, label: String(title?.text ?? '').trim() || id, nodes: members, element: zone.id, ...(title ? { title: title.id } : {}), ...(around ? { parent: groupOfZone.get(around.id)! } : {}) };
  });

  const spread = (pick: (e: ServerElement) => number): number => {
    const values = nodes.map(node => pick(byElement.get(node.element)!));
    return values.length ? Math.max(...values) - Math.min(...values) : 0;
  };
  const bars = ganttChart(elements, nodes, groups);
  const gantt = bars > 0 && bars === nodes.length;
  if (bars && !gantt) warnings.push('The canvas has a Gantt chart and other shapes: pass a frame to read one of them as a Gantt chart');
  const er = !sequence && edges.length > 0 && edges.every(edge => edge.cardinality);
  const lanes = zones.some(zone => intentOf(zone).lane);
  return { type: gantt ? 'gantt' : sequence ? 'sequence' : er ? 'er' : lanes ? 'swimlane' : 'flow', nodes, edges, groups, notes, warnings, direction: spread(e => e.x) > spread(e => e.y) * 1.2 ? 'right' : 'down' };
}

// The bars of a Gantt chart: their dates come from where they are against their chart's axis, their names and sections from
// the text beside them. The text of a chart is not notes. Returns how many nodes are bars.
function ganttChart(elements: readonly Loose[], nodes: ExtractedNode[], groups: ExtractedGroup[]): number {
  const axes = elements.filter(e => intentOf(e).part === 'axis');
  const tasks = nodes.filter(node => node.kind === 'task' || node.kind === 'milestone');
  if (!axes.length || !tasks.length) return 0;
  const byId = new Map(elements.map(e => [e.id, e]));
  // A copy of a chart carries the same chart name, so of those the nearest axis is the one.
  const axisOf = (element: ServerElement): Loose | undefined => {
    const away = (axis: Loose): number => Math.max(axis.x - element.x, element.x - axis.x - (axis.width ?? 0), 0) + Math.abs(element.y - axis.y);
    // An axis heads its chart, so one above comes before a nearer one below, where a copy of the chart may be.
    const below = (axis: Loose): number => Number(axis.y > element.y);
    // Names and headings stand left of their axis, so one starting to their right comes before a copy's that ends to their left.
    const before = (axis: Loose): number => Number(element.type === 'text' && axis.x < element.x);
    return axes.filter(axis => intentOf(axis).chart === intentOf(element).chart && (axis.frameId ?? null) === (element.frameId ?? null)).sort((a, b) => below(a) - below(b) || before(a) - before(b) || away(a) - away(b))[0];
  };
  const taskAxis = new Map<ExtractedNode, Loose>();
  for (const task of tasks) {
    const bar = byId.get(task.element)!;
    const axis = axisOf(bar);
    if (!axis) continue;
    taskAxis.set(task, axis);
    const { from, ppd } = intentOf(axis);
    const left = task.kind === 'milestone' ? bar.x + (bar.width ?? 0) / 2 : bar.x;
    task.start = isoDay(Date.parse(from!) + Math.round((left - axis.x) / Number(ppd)) * DAY);
    task.days = task.kind === 'milestone' ? 0 : Math.max(1, Math.round((bar.width ?? 0) / Number(ppd)));
    const name = elements.filter(e => intentOf(e).part === 'name' && intentOf(e).id === intentOf(bar).id && axisOf(e) === axis)
      .sort((a, b) => Math.abs(midY(a) - midY(bar)) - Math.abs(midY(b) - midY(bar)))[0];
    if (name) { task.label = String(name.text ?? '').trim(); task.labelElement = name.id; }
  }
  const used = new Set(groups.map(g => g.id));
  for (const heading of elements.filter(e => intentOf(e).part === 'section')) {
    const own = intentOf(heading).group!;
    let id = own;
    for (let n = 2; used.has(id); n++) id = `${own}-${n}`;
    used.add(id);
    const axis = axisOf(heading);
    groups.push({ id, label: String(heading.text ?? '').trim(), nodes: tasks.filter(t => taskAxis.get(t) === axis && intentOf(byId.get(t.element)!).section === own).map(t => t.id), element: heading.id });
  }
  return taskAxis.size;
}

function toMermaidGantt(diagram: ExtractedDiagram): string {
  const ids = mermaidIds(diagram.nodes);
  const line = (node: ExtractedNode): string => `  ${(node.label || node.id).replace(/[:\n]+/g, ' ')} :${node.days ? '' : 'milestone, '}${ids.get(node.id)}, ${node.start}, ${node.days}d`;
  const sectioned = new Set(diagram.groups.flatMap(g => g.nodes));
  return ['gantt', '  dateFormat YYYY-MM-DD', ...diagram.nodes.filter(n => !sectioned.has(n.id)).map(line),
    ...diagram.groups.flatMap(g => [`  section ${g.label}`, ...diagram.nodes.filter(n => g.nodes.includes(n.id)).map(line)])].join('\n');
}

const quote = (text: string): string => `"${text.replace(/"/g, '#quot;').replace(/\n/g, '<br/>')}"`;

// A name that Mermaid can use for each node, with no two alike (or equal to a reserved word).
function mermaidIds(nodes: readonly ExtractedNode[], reserved: readonly string[] = []): Map<string, string> {
  const ids = new Map<string, string>();
  const used = new Set<string>(reserved);
  for (const node of nodes) {
    const wanted = node.id.replace(/[^A-Za-z0-9_]/g, '_');
    let id = wanted;
    for (let n = 2; used.has(id); n++) id = `${wanted}_${n}`;
    used.add(id);
    ids.set(node.id, id);
  }
  return ids;
}

/** The Intent as a Mermaid flowchart, to read or to keep next to the code. Kinds with no Mermaid shape are drawn as boxes. */
export function toMermaid(diagram: ExtractedDiagram): string {
  if (diagram.type === 'sequence') return toMermaidSequence(diagram);
  if (diagram.type === 'er') return toMermaidEr(diagram);
  if (diagram.type === 'gantt') return toMermaidGantt(diagram);
  const ids = mermaidIds(diagram.nodes, ['end']);
  const shape = (node: ExtractedNode): string => {
    const id = ids.get(node.id)!;
    if (node.kind === 'start' || node.kind === 'end') return `${id}[" "]`;
    const text = quote(node.number === undefined ? node.label || node.id : `${node.number}. ${node.label}`);
    switch (node.kind) {
      case 'decision': return `${id}{${text}}`;
      case 'terminator': return `${id}([${text}])`;
      case 'database': return `${id}[(${text})]`;
      case 'note': return `${id}>${text}]`;
      default: return `${id}[${text}]`;
    }
  };
  const lines = [`flowchart ${diagram.direction === 'right' ? 'LR' : 'TD'}`];
  const grouped = new Set(diagram.groups.flatMap(group => group.nodes));
  for (const node of diagram.nodes) if (!grouped.has(node.id)) lines.push(`  ${shape(node)}`);
  const subgraph = (group: ExtractedGroup, indent: string): void => {
    const inner = diagram.groups.filter(other => other.parent === group.id);
    lines.push(`${indent}subgraph g${diagram.groups.indexOf(group) + 1}[${quote(group.label)}]`);
    for (const id of group.nodes) if (!inner.some(other => other.nodes.includes(id))) lines.push(`${indent}  ${shape(diagram.nodes.find(node => node.id === id)!)}`);
    for (const other of inner) subgraph(other, `${indent}  `);
    lines.push(`${indent}end`);
  };
  for (const group of diagram.groups) if (!group.parent) subgraph(group, '  ');
  // An edge can end at a subgraph, which is named by its position.
  const subgraphs = new Map(diagram.groups.map((group, index) => [group.id, `g${index + 1}`]));
  const named = (id: string): string | undefined => ids.get(id) ?? subgraphs.get(id);
  for (const edge of diagram.edges) {
    const arrow = edge.both ? '<-->' : edge.style ? '-.->' : '-->';
    lines.push(`  ${named(edge.from)} ${arrow}${edge.label ? `|${quote(edge.label)}|` : ''} ${named(edge.to)}`);
  }
  return lines.join('\n');
}

const KEYS = /^(?:PK|FK|UK)(?:,(?:PK|FK|UK))*$/;

// A card's row is "KEY name  type" (a table drawn by layout_diagram) or "type name KEY" (read off the converter's drawing).
function attribute(line: string, kind: string): string {
  const parts = line.trim().split(/\s+/);
  const key = kind === 'table' ? (KEYS.test(parts[0]!) ? parts.shift() : undefined) : (parts.length > 2 && KEYS.test(parts.at(-1)!) ? parts.pop() : undefined);
  const [type, name] = kind === 'table' ? [parts.slice(1).join('_') || 'string', parts[0]] : [parts[0], parts.slice(1).join('_')];
  return `${type} ${name}${key ? ` ${key}` : ''}`;
}

function toMermaidEr(diagram: ExtractedDiagram): string {
  const names = mermaidIds(diagram.nodes);
  const lines = ['erDiagram'];
  for (const node of diagram.nodes) {
    const name = names.get(node.id)!;
    const alias = node.label && node.label !== name ? `["${node.label.replace(/"/g, '#quot;')}"]` : '';
    if (node.body?.length) lines.push(`  ${name}${alias} {`, ...node.body.map(line => `    ${attribute(line, node.kind)}`), '  }');
    else lines.push(`  ${name}${alias}${alias ? ' {\n  }' : ''}`);
  }
  for (const edge of diagram.edges) {
    const { from = 'one', to = 'one' } = edge.cardinality ?? {};
    lines.push(`  ${names.get(edge.from)} ${LEFT_SYMBOL[from]}${edge.style ? '..' : '--'}${RIGHT_SYMBOL[to]} ${names.get(edge.to)} : ${edge.label ? quote(edge.label) : '""'}`);
  }
  return lines.join('\n');
}

function toMermaidSequence(diagram: ExtractedDiagram): string {
  const ids = mermaidIds(diagram.nodes);
  const lines = ['sequenceDiagram', ...diagram.nodes.map(node => `  participant ${ids.get(node.id)} as ${node.label.replace(/\n/g, '<br/>') || node.id}`)];
  for (const edge of diagram.edges) lines.push(`  ${ids.get(edge.from)}${edge.style ? '-->>' : '->>'}${ids.get(edge.to)}: ${edge.label ?? ''}`.trimEnd());
  return lines.join('\n');
}

export interface Definition {
  nodes: Array<{ id: string; label?: string; kind?: string; start?: string; days?: number }>;
  edges?: Array<{ from: string; to: string; label?: string; style?: string; cardinality?: EdgeCardinality; relation?: Relation; fromColumn?: string; toColumn?: string }>;
  groups?: Array<{ id?: string; label: string; nodes: string[] }>;
  /** True when the definition came from Mermaid: dashed and dotted are then the same line. */
  looseStyle?: boolean;
}

export interface DiagramDiff {
  /** True when the canvas shows what the definition says. */
  same: boolean;
  missingNodes: Array<{ id: string; label?: string }>;
  extraNodes: Array<{ id: string; label: string; element: string }>;
  changedNodes: Array<{ id: string; what: 'label' | 'kind' | 'start' | 'days'; defined: string; canvas: string }>;
  missingEdges: Array<{ from: string; to: string; label?: string }>;
  extraEdges: Array<{ from: string; to: string; label?: string; element: string }>;
  reversedEdges: Array<{ from: string; to: string }>;
  changedEdges: Array<{ from: string; to: string; what: 'label' | 'style' | 'cardinality' | 'column' | 'relation'; defined: string; canvas: string }>;
  changedGroups: Array<{ label: string; missing: string[]; extra: string[] }>;
  missingGroups: string[];
  extraGroups: string[];
}

// A step's number is part of its title in Mermaid text, so it is not part of what is compared.
const styleOf = (style: string | undefined): string => (style === 'dashed' || style === 'dotted' ? style : 'solid');
// Mermaid has one broken line, so a definition read from it cannot tell dashed from dotted.
const sameStyle = (wanted: string | undefined, canvas: string | undefined, loose: boolean): boolean => styleOf(wanted) === styleOf(canvas) || (loose && styleOf(wanted) !== 'solid' && styleOf(canvas) !== 'solid');

/** What differs between a definition (what the diagram should say) and the canvas as extracted. Matching is by id, then by label. */
export function diffDiagram(canvas: ExtractedDiagram, definition: Definition): DiagramDiff {
  const used = new Set<string>();
  const canvasOf = new Map<string, ExtractedNode>();
  const missingNodes: DiagramDiff['missingNodes'] = [];
  const changedNodes: DiagramDiff['changedNodes'] = [];
  const byId = new Map(canvas.nodes.map(node => [node.id, node]));
  const byLabel = new Map<string, ExtractedNode[]>();
  for (const node of canvas.nodes) byLabel.set(norm(node.label), [...(byLabel.get(norm(node.label)) ?? []), node]);

  for (const wanted of definition.nodes) {
    let found = byId.get(wanted.id);
    if (found && used.has(found.id)) found = undefined;
    if (!found) {
      const candidates = (byLabel.get(norm(wanted.label ?? wanted.id)) ?? []).filter(node => !used.has(node.id));
      if (candidates.length === 1) found = candidates[0];
    }
    if (!found) { missingNodes.push({ id: wanted.id, ...(wanted.label ? { label: wanted.label } : {}) }); continue; }
    used.add(found.id);
    canvasOf.set(wanted.id, found);
    if (wanted.label !== undefined && norm(wanted.label) !== norm(found.label)) changedNodes.push({ id: wanted.id, what: 'label', defined: wanted.label, canvas: found.label });
    for (const what of ['start', 'days'] as const) {
      if (wanted[what] !== undefined && wanted[what] !== found[what]) changedNodes.push({ id: wanted.id, what, defined: String(wanted[what]), canvas: String(found[what] ?? 'none') });
    }
    if (wanted.kind !== undefined && wanted.kind !== found.kind) changedNodes.push({ id: wanted.id, what: 'kind', defined: wanted.kind, canvas: found.kind });
  }
  const extraNodes = canvas.nodes.filter(node => !used.has(node.id)).map(node => ({ id: node.id, label: node.label, element: node.element }));

  const free = [...canvas.edges];
  const take = (from: string, to: string, label: string | undefined): ExtractedEdge | undefined => {
    const same = free.filter(edge => edge.from === from && edge.to === to);
    const pick = same.find(edge => norm(edge.label) === norm(label)) ?? same[0];
    if (pick) free.splice(free.indexOf(pick), 1);
    return pick;
  };
  const missingEdges: DiagramDiff['missingEdges'] = [];
  const reversedEdges: DiagramDiff['reversedEdges'] = [];
  const changedEdges: DiagramDiff['changedEdges'] = [];
  for (const wanted of definition.edges ?? []) {
    // A group (by its id) can be an end too.
    const [from, to] = [wanted.from, wanted.to].map(end => canvasOf.get(end)?.id ?? (canvas.groups.some(group => group.id === end) ? end : undefined));
    const edge = from && to ? take(from, to, wanted.label) : undefined;
    if (edge) {
      if (wanted.label !== undefined && norm(wanted.label) !== norm(edge.label)) changedEdges.push({ from: wanted.from, to: wanted.to, what: 'label', defined: wanted.label, canvas: edge.label ?? '' });
      for (const end of ['from', 'to'] as const) {
        const [definedColumn, drawnColumn] = [wanted[`${end}Column`], edge[`${end}Column`]];
        if (definedColumn !== undefined && definedColumn !== (drawnColumn ?? '')) changedEdges.push({ from: wanted.from, to: wanted.to, what: 'column', defined: `${end}: ${definedColumn}`, canvas: `${end}: ${drawnColumn ?? 'the table'}` });
      }
      for (const end of ['from', 'to'] as const) {
        const [defined, drawn] = [wanted.cardinality?.[end], edge.cardinality?.[end]];
        if (defined && drawn && defined !== drawn) changedEdges.push({ from: wanted.from, to: wanted.to, what: 'cardinality', defined: `${end}: ${defined}`, canvas: `${end}: ${drawn}` });
      }
      if (wanted.relation && wanted.relation !== edge.relation) changedEdges.push({ from: wanted.from, to: wanted.to, what: 'relation', defined: wanted.relation, canvas: edge.relation ?? 'none' });
      // An implementation is dashed by what it is.
      if (!(wanted.relation === 'implementation' && wanted.style === undefined) && !sameStyle(wanted.style, edge.style, !!definition.looseStyle)) changedEdges.push({ from: wanted.from, to: wanted.to, what: 'style', defined: styleOf(wanted.style), canvas: styleOf(edge.style) });
      continue;
    }
    const back = from && to ? take(to, from, wanted.label) : undefined;
    if (back) reversedEdges.push({ from: wanted.from, to: wanted.to });
    else missingEdges.push({ from: wanted.from, to: wanted.to, ...(wanted.label ? { label: wanted.label } : {}) });
  }
  const nameOf = (id: string): string => canvas.nodes.find(node => node.id === id)?.label || id;
  const extraEdges = free.map(edge => ({ from: edge.from, to: edge.to, ...(edge.label ? { label: edge.label } : {}), element: edge.element }));

  const missingGroups: string[] = [];
  const changedGroups: DiagramDiff['changedGroups'] = [];
  const matched = new Set<string>();
  for (const wanted of definition.groups ?? []) {
    const found = canvas.groups.find(group => !matched.has(group.id) && norm(group.label) === norm(wanted.label));
    if (!found) { missingGroups.push(wanted.label); continue; }
    matched.add(found.id);
    // A group named as a member stands for its nodes.
    const leaves = (ids: string[], seen = new Set<string>()): string[] => ids.flatMap(id => {
      const inner = definition.groups!.find(group => group.id === id);
      return !inner ? [id] : seen.has(id) ? [] : leaves(inner.nodes, seen.add(id));
    });
    const members = leaves(wanted.nodes);
    const wantedIds = new Set(members.map(id => canvasOf.get(id)?.id).filter((id): id is string => !!id));
    const missing = members.filter(id => !canvasOf.has(id) || !found.nodes.includes(canvasOf.get(id)!.id));
    const extra = found.nodes.filter(id => !wantedIds.has(id)).map(nameOf);
    if (missing.length || extra.length) changedGroups.push({ label: wanted.label, missing, extra });
  }
  const extraGroups = canvas.groups.filter(group => !matched.has(group.id)).map(group => group.label);

  const same = [missingNodes, extraNodes, changedNodes, missingEdges, extraEdges, reversedEdges, changedEdges, changedGroups, missingGroups, extraGroups].every(list => list.length === 0);
  return { same, missingNodes, extraNodes, changedNodes, missingEdges, extraEdges, reversedEdges, changedEdges, changedGroups, missingGroups, extraGroups };
}
