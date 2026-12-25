import { createRequire } from 'node:module';
import { CHAR_EM } from './layout-check.js';
import { linkTo, resolveLink } from './links.js';
import type { Evidence } from './evidence.js';
import { isShapeKind, shapeElements, shapeSize } from './shapes.js';
import { asMapNode, asPlanned, mindTree, radialPositions } from './mindmap-layout.js';
import { layoutPacked, type LayoutEdge } from './layout-pack.js';
import { swimlanes } from './swimlane-layout.js';

export type NodeKind = 'box' | 'decision' | 'terminator' | 'database' | 'queue' | 'cloud' | 'person' | 'note' | 'table' | 'step' | 'json' | 'class' | 'state' | 'start' | 'end';
export type ColorName = 'blue' | 'green' | 'red' | 'purple' | 'orange' | 'cyan' | 'gray';

export interface DiagramRow { name: string; value?: string; marker?: string }
export interface DiagramNode {
  id: string;
  label?: string;
  kind?: NodeKind;
  /** table: columns (name, type as value, key marker); step: sections (name = Reads, value = what); class: members (name, type as value, visibility as marker; a name with "(" is a method). */
  rows?: DiagramRow[];
  json?: unknown;
  color?: ColorName;
  /** Gantt: the first day (YYYY-MM-DD; by default when what it depends on has ended) and how many days it takes (0: a milestone). */
  start?: string;
  days?: number;
  /** A step's number, shown before its title. */
  number?: number | string;
  /** Where Ctrl or Cmd and a click on the node goes: another node of the diagram, or a frame (by name) or an element already on the canvas. */
  link?: string;
  /** Where this node came from, and how sure that is. */
  evidence?: Evidence;
}
export const CARDINALITIES = ['one', 'zero-or-one', 'one-or-many', 'zero-or-many'] as const;
export type Cardinality = typeof CARDINALITIES[number];
export type EdgeCardinality = { from?: Cardinality; to?: Cardinality };
/** How two classes of a UML class diagram are related; a dependency is a plain dashed edge. */
export const RELATIONS = ['inheritance', 'implementation', 'composition', 'aggregation'] as const;
export type Relation = typeof RELATIONS[number];
export interface DiagramEdge {
  from: string; to: string; label?: string; style?: 'solid' | 'dashed' | 'dotted';
  /** How many of the node at each end take part (an ER relationship), drawn as a crow's foot at that end. */
  cardinality?: EdgeCardinality;
  /** inheritance and implementation run from the subtype to the supertype, composition and aggregation from the whole to its part. */
  relation?: Relation;
  /** A column of a table node: the arrow joins that row of the table, not the table. */
  fromColumn?: string; toColumn?: string;
  evidence?: Evidence;
}
/** `nodes` may name other groups (by id), which are then drawn inside this one. */
export interface DiagramGroup { id?: string; label: string; nodes: string[]; color?: ColorName }
export interface DiagramSpec {
  /** A mind map: a tree drawn round its centre instead of in layers. Swimlane: each group is a lane across a flow that runs right. */
  type?: 'mindmap' | 'swimlane';
  nodes: DiagramNode[];
  edges?: DiagramEdge[];
  groups?: DiagramGroup[];
  direction?: 'right' | 'down';
  /** Space between shapes (default 60). */
  spacing?: number;
  /** Put in front of every element id, so a second diagram can sit beside the first. */
  idPrefix?: string;
}

export interface DiagramElement { [key: string]: unknown; id?: string; type: string; x: number; y: number }
export interface LaidOutDiagram {
  /** What was left out or changed to draw the rest (an edge to a node that does not exist, an id already taken). */
  warnings: string[];
  /** The prefix put in front of every id: the one asked for, or one chosen because the ids were taken. */
  idPrefix: string;
  elements: DiagramElement[];
  /** Node id -> element id of the shape an arrow binds to. */
  shapes: Record<string, string>;
  width: number;
  height: number;
}

// Strokes and the pastel fill that goes with each (the design guide's palette).
export const PALETTE: Record<ColorName, { stroke: string; fill: string }> = {
  blue: { stroke: '#1971c2', fill: '#a5d8ff' },
  green: { stroke: '#2f9e44', fill: '#b2f2bb' },
  red: { stroke: '#e03131', fill: '#ffc9c9' },
  purple: { stroke: '#9c36b5', fill: '#eebefa' },
  orange: { stroke: '#e8590c', fill: '#ffd8a8' },
  cyan: { stroke: '#0c8599', fill: '#99e9f2' },
  gray: { stroke: '#868e96', fill: '#e9ecef' }
};
export const COLOR_NAMES = Object.keys(PALETTE) as ColorName[];
export const DEFAULT_COLOR: Record<NodeKind, ColorName> = { box: 'blue', decision: 'orange', terminator: 'green', database: 'cyan', queue: 'orange', cloud: 'gray', person: 'purple', note: 'gray', table: 'blue', step: 'purple', json: 'gray', class: 'blue', state: 'blue', start: 'gray', end: 'gray' };

const FONT = 16;
const SMALL = 14;
const MONO = 3;
const MAX_JSON_LINES = 40;
const MONO_EM = 0.6;
const LINE_EM = 1.25;
// A table drawn with its columns as shapes: one row each, so an arrow can join a column.
const ROW_H = Math.ceil(SMALL * LINE_EM + 16);
/** The id of the shape for a table's row (counting from 0) in the table with this shape id. */
export const rowId = (table: string, index: number): string => `${table}:row-${index + 1}`;
const GROUP_PAD = { top: 44, side: 24, bottom: 24 };
const LOOP_ROOM = 40;
const ZONE_FONT = 18;

// What a shape means, kept on it so it can be read back (see diagram-extract.ts); the position and look stay the layout's.
export const intent = (record: Record<string, string>): { customData: { intent: Record<string, string> } } => ({ customData: { intent: record } });

const widest = (lines: string[]): number => Math.max(0, ...lines.map(l => l.length));
const linesOf = (text: string): string[] => text.split('\n');

// The words of a text in at most `count` lines of about the same length.
function wrapWords(text: string, count: number): string[] {
  const target = Math.ceil(text.length / count);
  const lines: string[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = lines.at(-1);
    if (last !== undefined && (last.length < target || lines.length === count)) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

// Excalidraw has no crow's foot with a zero, so an optional end is drawn as the plain one; the exact value is kept on the arrow.
const CROWFOOT: Record<Cardinality, string> = { 'one': 'crowfoot_one', 'zero-or-one': 'crowfoot_one', 'one-or-many': 'crowfoot_one_or_many', 'zero-or-many': 'crowfoot_many' };

const RELATION_HEADS: Record<Relation, Record<string, unknown>> = {
  inheritance: { startArrowhead: null, endArrowhead: 'triangle_outline' },
  implementation: { startArrowhead: null, endArrowhead: 'triangle_outline', strokeStyle: 'dashed' },
  composition: { startArrowhead: 'diamond', endArrowhead: null },
  aggregation: { startArrowhead: 'diamond_outline', endArrowhead: null }
};

/** The arrowheads of an edge: an arrow at its end, those of its UML relation, or the crow's feet of its cardinality. */
export function edgeHeads(edge: Pick<DiagramEdge, 'cardinality' | 'relation'>): Record<string, unknown> {
  // Recorded, since a dashed or dotted line does not say which of inheritance and implementation was meant.
  if (edge.relation) return { ...RELATION_HEADS[edge.relation], ...intent({ relation: edge.relation }) };
  const { from, to } = edge.cardinality ?? {};
  if (!from && !to) return { endArrowhead: 'arrow' };
  return { startArrowhead: from ? CROWFOOT[from] : null, endArrowhead: to ? CROWFOOT[to] : null, ...intent({ ...(from ? { cardinalityFrom: from } : {}), ...(to ? { cardinalityTo: to } : {}) }) };
}

/** A decision's label on the lines it is drawn with, and the size of the diamond that holds them. */
export function wrapDecision(label: string, fontSize = FONT): { text: string; width: number; height: number } {
  // The text of a diamond fits in about half of its width and height, that of an ellipse in about 55%.
  const size = (lines: string[], font = FONT): [number, number] => [Math.max(150, Math.ceil(widest(lines) * font * CHAR_EM * 2.2 + 40)), Math.max(100, Math.ceil(lines.length * font * LINE_EM * 2.2 + 30))];
  // The lines are picked at the layout's own font size, so a label wraps the same whatever size it is drawn at.
  // A question on one line makes a very wide, flat diamond: it is wrapped to the number of lines that comes nearest to 2:1.
  const off = (lines: string[]): number => Math.abs(size(lines)[0] / size(lines)[1] - 2);
  const typed = linesOf(label);
  const lines = typed.length > 1 ? typed : [1, 2, 3].map(n => wrapWords(label, n)).reduce((best, next) => (off(next) < off(best) ? next : best));
  const [width, height] = size(lines, fontSize);
  return { text: lines.join('\n'), width, height };
}

export interface Sized { width: number; height: number; build(x: number, y: number): DiagramElement[] }

export interface Parts { header: string; body: string }

/** One node sized to its label, to add to a diagram that is already drawn. The ids of a card's parts avoid `taken`. */
export function buildNode(node: DiagramNode, taken: ReadonlySet<string>): Sized {
  const unique = (wanted: string): string => {
    let id = wanted;
    for (let n = 2; taken.has(id); n++) id = `${wanted}-${n}`;
    return id;
  };
  const kind = node.kind ?? 'box';
  return sizeNode(node, '', isCard(kind) ? { header: unique(`${node.id}-header`), body: unique(`${node.id}-body`) } : undefined);
}

export const isCard = (kind: string | undefined): boolean => kind === 'table' || kind === 'step' || kind === 'json' || kind === 'class';
const INK = '#1e1e1e';
const MARKER = 28;

export function sizeNode(node: DiagramNode, prefix: string, parts?: Parts): Sized {
  const id = `${prefix}${node.id}`;
  const kind = node.kind ?? 'box';
  const color = PALETTE[node.color ?? DEFAULT_COLOR[kind]];
  const label = node.label ?? node.id;
  const labelLines = linesOf(label);
  const textW = widest(labelLines) * FONT * CHAR_EM;
  const textH = labelLines.length * FONT * LINE_EM;
  const base = { strokeColor: color.stroke, backgroundColor: color.fill, fillStyle: 'solid', fontSize: FONT };

  if (kind === 'start' || kind === 'end') {
    // A filled dot, and for the end a ring round it: no label, so the Intent is all that says which it is.
    const size = kind === 'end' ? MARKER + 8 : MARKER;
    const dot = { type: 'ellipse', strokeColor: INK, backgroundColor: INK, fillStyle: 'solid', roughness: 0 };
    const lane = kind === 'end' ? { groupIds: [`${id}:marker`] } : {};
    return {
      width: size, height: size,
      build: (x, y) => kind === 'start'
        ? [{ ...dot, id, x, y, width: size, height: size, ...intent({ id: node.id, kind }) }]
        : [
          { ...dot, id, x, y, width: size, height: size, backgroundColor: 'transparent', ...lane, ...intent({ id: node.id, kind }) },
          { ...dot, id: `${id}:dot`, x: x + 8, y: y + 8, width: size - 16, height: size - 16, ...lane, ...intent({ id: node.id, part: 'shape' }) }
        ]
    };
  }

  if (isCard(kind)) {
    const title = kind === 'step' && node.number !== undefined ? `${node.number}. ${label}` : label;
    const rows = node.rows ?? [];
    // A class lists its attributes, then its methods under a rule, which lies on the empty line between them.
    const methods = kind === 'class' ? rows.filter(row => row.name.includes('(')) : [];
    const fields = kind === 'class' ? rows.filter(row => !row.name.includes('(')) : [];
    const divider = fields.length && methods.length ? fields.length : -1;
    const body = kind === 'json' ? jsonLines(node.json)
      : kind === 'class' ? [...fields.map(memberLine), ...(divider < 0 ? [] : ['']), ...methods.map(memberLine)]
        : rows.map(row => rowLine(kind as 'table' | 'step', row, rows));
    const bodyW = widest(body) * SMALL * MONO_EM;
    // A table is one component, a group: a coloured title bar and a bordered rectangle for each column, so an arrow can join a column.
    // The first shape, with the table's id, is an invisible frame around them: it is where an arrow to the whole table lands.
    // A label is wrapped to its shape's width less a margin, so rows are wider than their text.
    const width = Math.max(180, Math.ceil(Math.max(bodyW, widest(linesOf(title)) * FONT * CHAR_EM) + (kind === 'table' ? 56 : 32)));
    const header = Math.ceil(linesOf(title).length * FONT * LINE_EM + 20);
    if (kind === 'table') {
      const lane = [`${id}:card`];
      const longest = widest(body);
      const height = header + body.length * ROW_H;
      return {
        width, height,
        build: (x, y) => [
          { id, type: 'rectangle', x, y, width, height, strokeColor: 'transparent', backgroundColor: 'transparent', roughness: 0, groupIds: lane, ...intent({ id: node.id, kind }) },
          { id: `${prefix}${parts!.header}`, type: 'rectangle', x, y, width, height: header, text: title, ...base, roughness: 0, roundness: null, groupIds: lane, ...intent({ id: node.id, part: 'header' }) },
          // Padded to one length, so the left-aligned rows start at the same place.
          ...body.map((line, i) => ({ id: rowId(id, i), type: 'rectangle', x, y: y + header + i * ROW_H, width, height: ROW_H, label: { text: line + NBSP.repeat(longest - line.length), textAlign: 'left' as const, strokeColor: '#1e1e1e' }, fontSize: SMALL, fontFamily: MONO, strokeColor: color.stroke, backgroundColor: '#ffffff', fillStyle: 'solid', roughness: 0, roundness: null, groupIds: lane, ...intent({ id: node.id, part: 'row', column: node.rows![i]!.name }) }))
        ]
      };
    }
    const bodyH = body.length ? Math.ceil(body.length * SMALL * LINE_EM + 20) : 0;
    return {
      width, height: header + bodyH,
      build: (x, y) => [
        { id, type: 'rectangle', x, y, width, height: header + bodyH, strokeColor: color.stroke, backgroundColor: '#ffffff', fillStyle: 'solid', roughness: 0, groupIds: [`${id}:card`], ...intent({ id: node.id, kind }) },
        { id: `${prefix}${parts!.header}`, type: 'rectangle', x, y, width, height: header, text: title, ...base, roughness: 0, groupIds: [`${id}:card`], ...intent({ id: node.id, part: 'header' }) },
        ...(body.length ? [{ id: `${prefix}${parts!.body}`, type: 'text', x: x + 14, y: y + header + 10, width: Math.ceil(bodyW), height: Math.ceil(body.length * SMALL * LINE_EM), text: body.join('\n'), fontSize: SMALL, fontFamily: MONO, strokeColor: '#1e1e1e', groupIds: [`${id}:card`], ...intent({ id: node.id, part: 'body' }) }] : []),
        ...(divider < 0 ? [] : [{ id: `${id}:rule`, type: 'line', x, y: y + header + 10 + Math.round((divider + 0.5) * SMALL * LINE_EM), width, height: 0, points: [[0, 0], [width, 0]], strokeColor: color.stroke, roughness: 0, groupIds: [`${id}:card`], ...intent({ id: node.id, part: 'shape' }) }])
      ]
    };
  }

  if (isShapeKind(kind)) {
    const { width, height } = shapeSize(kind, textW, textH);
    return { width, height, build: (x, y) => shapeElements({ id, nodeId: node.id, kind, x, y, width, height, label, stroke: color.stroke, fill: color.fill, fontSize: FONT }) };
  }
  if (kind === 'decision') {
    const { text, width, height } = wrapDecision(label);
    // The label as given is kept beside a wrapped one, so it is read back without the line breaks made here.
    return { width, height, build: (x, y) => [{ id, type: 'diamond', x, y, width, height, text, ...base, ...intent({ id: node.id, kind, ...(text === label ? {} : { label }) }) }] };
  }
  if (kind === 'terminator') {
    const [width, height] = [Math.max(120, Math.ceil(textW / 0.55 + 40)), Math.max(60, Math.ceil(textH / 0.7 + 20))];
    return { width, height, build: (x, y) => [{ id, type: 'ellipse', x, y, width, height, text: label, ...base, ...intent({ id: node.id, kind }) }] };
  }
  const [width, height] = [Math.max(120, Math.ceil(textW + 40)), Math.max(60, Math.ceil(textH + 36))];
  const extra = kind === 'note' ? { strokeStyle: 'dashed', fontSize: SMALL } : kind === 'state' ? { roundness: { type: 3 } } : {};
  return { width, height, build: (x, y) => [{ id, type: 'rectangle', x, y, width, height, text: label, ...base, ...extra, ...intent({ id: node.id, kind }) }] };
}

const memberLine = (row: DiagramRow): string => `${row.marker ? `${row.marker} ` : ''}${row.name}${row.value ? `: ${row.value}` : ''}`;

// One line per row, aligned in columns (the body is monospace): "PK id        uuid".
function rowLine(kind: 'table' | 'step', row: DiagramRow, all: DiagramRow[]): string {
  if (kind === 'step') return `${row.name}: ${row.value ?? ''}`.trimEnd();
  const marker = Math.max(0, ...all.map(r => (r.marker ?? '').length));
  const name = Math.max(...all.map(r => r.name.length));
  // The padding is non-breaking: the editor wraps a label by its spaces and would squeeze a run of them into one.
  const pad = (text: string, length: number): string => text + NBSP.repeat(length - text.length);
  return `${pad(row.marker ?? '', marker)}${marker ? ' ' : ''}${pad(row.name, name)}${row.value ? `${NBSP}${NBSP}${row.value}` : ''}`.trimEnd();
}

const NBSP = '\u00a0';
const MAX_JSON_DEPTH = 6;
const MAX_JSON_ITEMS = 20;
const MAX_JSON_LINE = 100;

// An example value to read, not a data dump: it is cut to a few levels, a few items and short strings, so any value can be shown.
function trimJson(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.length > 80 ? `${value.slice(0, 80)}…` : value;
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_JSON_DEPTH) return Array.isArray(value) ? ['…'] : '{…}';
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_JSON_ITEMS).map(item => trimJson(item, depth + 1));
    return value.length > MAX_JSON_ITEMS ? [...items, '…'] : items;
  }
  const entries = Object.entries(value).slice(0, MAX_JSON_ITEMS).map(([key, item]) => [key, trimJson(item, depth + 1)] as const);
  return Object.fromEntries(Object.keys(value).length > MAX_JSON_ITEMS ? [...entries, ['…', '…']] : entries);
}

function jsonLines(value: unknown): string[] {
  const lines = (JSON.stringify(trimJson(value), null, 2) ?? '').split('\n').map(line => (line.length > MAX_JSON_LINE ? `${line.slice(0, MAX_JSON_LINE)}…` : line));
  return lines.length > MAX_JSON_LINES ? [...lines.slice(0, MAX_JSON_LINES), '…'] : lines;
}

interface ElkNode { minWidth?: number; id: string; x?: number; y?: number; width?: number; height?: number; children?: ElkNode[]; edges?: unknown[]; layoutOptions?: Record<string, string> }
interface Elk { layout(graph: unknown): Promise<ElkNode> }

const require = createRequire(import.meta.url);
let elk: Elk | undefined;
const engine = (): Elk => (elk ??= new (require('elkjs/lib/elk.bundled.js') as new () => Elk)());

interface Plan {
  nodes: DiagramNode[];
  edges: DiagramEdge[];
  groups: Array<DiagramGroup & { zone: string; zoneLabel: string }>;
  parts: Map<string, Parts>;
  warnings: string[];
  /** Every element id the diagram will make, before any prefix. */
  ids: string[];
}

// Takes the description as it is and drops what cannot be drawn (reporting it), so a small mistake costs one edge and not the diagram.
function plan(spec: DiagramSpec): Plan {
  const warnings: string[] = [];
  const nodes: DiagramNode[] = [];
  const known = new Set<string>();
  for (const node of spec.nodes) {
    if (known.has(node.id)) { warnings.push(`Node "${node.id}" is listed twice; the first one is used`); continue; }
    known.add(node.id);
    nodes.push(node);
  }
  const drawnEdges = new Set<string>();
  // A column that is not a row of its table is dropped (reported), and the edge joins the table.
  const columnOf = (end: string, column: string | undefined): string | undefined => {
    const node = nodes.find(n => n.id === end);
    const named = node?.kind === 'table' ? (node.rows ?? []).filter(row => row.name === column).length : 0;
    if (column === undefined || named === 1) return column;
    if (named > 1) { warnings.push(`The table "${end}" has ${named} rows named "${column}"; the edge joins the first`); return column; }
    warnings.push(`The column "${column}" is not a row of the table "${end}", so the edge joins the table`);
    return undefined;
  };
  // A state or a class can point at itself; its arrow loops over a corner.
  const loops = new Set<string>();
  const groupNamed = new Set((spec.groups ?? []).flatMap(group => (group.id && !known.has(group.id) ? [group.id] : [])));
  const edges = (spec.edges ?? []).flatMap((given): DiagramEdge[] => {
    const missing = [given.from, given.to].find(end => !known.has(end) && !groupNamed.has(end));
    if (missing) { warnings.push(`An edge from "${given.from}" to "${given.to}" was left out: "${missing}" is not a node or a group`); return []; }
    const [fromColumn, toColumn] = [columnOf(given.from, given.fromColumn), columnOf(given.to, given.toColumn)];
    const edge: DiagramEdge = { ...given, fromColumn, toColumn };
    // Two columns of one table (a reference to itself) can be joined; the table to itself cannot.
    if (edge.from === edge.to && !(fromColumn && toColumn && fromColumn !== toColumn)) {
      const kind = nodes.find(n => n.id === edge.from)?.kind;
      if (kind !== 'state' && kind !== 'class') { warnings.push(`An edge from "${edge.from}" to itself was left out`); return []; }
      if (loops.has(edge.from)) { warnings.push(`"${edge.from}" has more than one edge to itself; one is drawn`); return []; }
      loops.add(edge.from);
    }
    const key = JSON.stringify([edge.from, edge.to, edge.label ?? '', fromColumn ?? '', toColumn ?? '']);
    if (drawnEdges.has(key)) { warnings.push(`The edge from "${edge.from}" to "${edge.to}" is listed twice; it is drawn once`); return []; }
    drawnEdges.add(key);
    return [edge];
  });
  // Ids the diagram makes beyond the nodes' own (a card's header and body, a zone and its title) never take one that is
  // already in use, and the ids groups were given count as in use: they get a number added.
  const taken = new Set([...known, ...groupNamed]);
  const unique = (id: string): string => {
    let out = id;
    for (let n = 2; taken.has(out); n++) out = `${id}-${n}`;
    taken.add(out);
    return out;
  };
  const parts = new Map<string, Parts>();
  for (const node of nodes) if (isCard(node.kind)) parts.set(node.id, { header: unique(`${node.id}-header`), body: unique(`${node.id}-body`) });
  const inGroup = new Set<string>();
  const parentOf = new Map<string, string>();
  const groups: Plan['groups'] = [];
  const zoned = new Set<string>();
  const within = (inner: string, outer: string): boolean => {
    for (let at = parentOf.get(inner); at !== undefined; at = parentOf.get(at)) if (at === outer) return true;
    return false;
  };
  (spec.groups ?? []).forEach((group, i) => {
    const own = group.id !== undefined && groupNamed.has(group.id) && !zoned.has(group.id);
    const members = group.nodes.filter(member => {
      if (!known.has(member) && !groupNamed.has(member)) { warnings.push(`Group "${group.label}" left out "${member}": it is not a node or a group`); return false; }
      if (groupNamed.has(member) && (!own || member === group.id || within(group.id!, member))) { warnings.push(`Group "${group.label}" left out "${member}": ${own ? 'a group cannot be inside itself' : 'only a group with an id of its own can hold groups'}`); return false; }
      if (inGroup.has(member)) { warnings.push(`"${member}" is in two groups; it stays in the first`); return false; }
      return true;
    });
    if (members.length === 0) { warnings.push(`Group "${group.label}" has no nodes and was left out`); return; }
    const zone = own ? group.id! : unique(group.id ?? `group-${i + 1}`);
    members.forEach(member => { inGroup.add(member); parentOf.set(member, zone); });
    zoned.add(zone);
    groups.push({ ...group, nodes: members, zone, zoneLabel: unique(`${zone}-label`) });
  });
  // A group named as a member may have been left out, for having nothing in it.
  for (let dropped = true; dropped;) {
    dropped = false;
    for (const group of groups) {
      group.nodes = group.nodes.filter(member => known.has(member) || zoned.has(member));
      if (!group.nodes.length) { warnings.push(`Group "${group.label}" has no nodes and was left out`); zoned.delete(group.zone); groups.splice(groups.indexOf(group), 1); dropped = true; break; }
    }
  }
  // ELK has no edge between a group and what is inside it.
  const joinable = edges.filter(edge => {
    const empty = [edge.from, edge.to].find(end => groupNamed.has(end) && !zoned.has(end));
    if (empty !== undefined) { warnings.push(`An edge from "${edge.from}" to "${edge.to}" was left out: the group "${empty}" has no nodes`); return false; }
    if ((zoned.has(edge.from) && within(edge.to, edge.from)) || (zoned.has(edge.to) && within(edge.from, edge.to))) { warnings.push(`An edge from "${edge.from}" to "${edge.to}" was left out: a group cannot be joined to its own members`); return false; }
    return true;
  });
  const rowIds = nodes.flatMap(node => (node.kind === 'table' ? (node.rows ?? []).map((_, i) => rowId(node.id, i)) : []));
  const ids = [...known, ...[...parts.values()].flatMap(p => [p.header, p.body]), ...rowIds, ...groups.flatMap(g => [g.zone, g.zoneLabel])];
  return { nodes, edges: joinable, groups, parts, warnings, ids };
}

// Every node is in a lane: those in no group go into one of their own, and a lane holds no lanes.
function laned(spec: DiagramSpec): DiagramSpec {
  const ids = new Set(spec.nodes.map(n => n.id));
  // A lane holds no lanes (reported by the caller); any other member that is no node is left for plan() to report.
  const lanes = new Set(spec.groups?.map(g => g.id));
  const groups = (spec.groups ?? []).map(g => ({ ...g, nodes: g.nodes.filter(n => ids.has(n) || !lanes.has(n)) }));
  const loose = [...ids].filter(id => !groups.some(g => g.nodes.includes(id)));
  return { ...spec, groups: loose.length ? [...groups, { label: 'Other', nodes: loose }] : groups };
}

/** The prefix to put in front of every id: the one asked for, or one that makes none of `ids` clash with what is on the canvas. */
export function choosePrefix(ids: readonly string[], taken: ReadonlySet<string>, requested: string | undefined, warnings: string[]): string {
  const base = requested ?? '';
  let prefix = base;
  if (ids.some(id => taken.has(prefix + id))) {
    for (let n = 2; ids.some(id => taken.has(prefix + id)); n++) prefix = `${base}d${n}-`;
    warnings.push(`Some ids were already on the canvas, so "${prefix}" was put in front of every id`);
  }
  return prefix;
}

// Tables that all point at one table (accounts, with their sessions, tokens and canvases) read best with that table in the
// middle and the others on both sides, so their arrows come in from both sides, not all along one edge. The sides are balanced
// by height. This is looked for in each group, or in the whole diagram when it has none; a diagram with a direction asked for
// keeps the layers. Returns the side of each such table: 0 and 2 for the sides, 1 for the hub.
const MIN_SPOKES = 3;
function starOf(drawn: Plan, requested: DiagramSpec['direction']): Map<string, 0 | 1 | 2> | undefined {
  if (requested) return undefined;
  const sides = new Map<string, 0 | 1 | 2>();
  for (const scope of drawn.groups.length ? drawn.groups.map(g => g.nodes) : [drawn.nodes.map(n => n.id)]) {
    const members = drawn.nodes.filter(n => scope.includes(n.id));
    if (!members.length) continue;
    const links = drawn.edges.filter(e => e.from !== e.to && scope.includes(e.from) && scope.includes(e.to));
    const degree = (id: string): number => links.filter(e => e.from === id || e.to === id).length;
    const hub = members.reduce((best, n) => (degree(n.id) > degree(best.id) ? n : best));
    const spokes = members.filter(n => n !== hub);
    if (members.some(n => n.kind !== 'table') || spokes.length < MIN_SPOKES || !links.every(e => e.from === hub.id || e.to === hub.id) || spokes.some(n => degree(n.id) === 0)) continue;
    const rowsOf = (n: DiagramNode): number => (n.rows?.length ?? 0) + 1;
    const total = { 0: 0, 2: 0 };
    sides.set(hub.id, 1);
    for (const n of [...spokes].sort((x, y) => rowsOf(y) - rowsOf(x))) {
      const to = total[0] <= total[2] ? 0 : 2;
      sides.set(n.id, to);
      total[to] += rowsOf(n);
    }
  }
  return sides.size ? sides : undefined;
}

// The positions of a mind map, in the shape the engine answers in.
function radialGraph(at: ReadonlyMap<string, { x: number; y: number }>, sized: ReadonlyMap<string, Sized>, prefix: string): ElkNode {
  const children = [...at].map(([id, point]): ElkNode => ({ id: `${prefix}${id}`, ...point, width: sized.get(id)!.width, height: sized.get(id)!.height }));
  return { id: 'root', children, width: Math.max(...children.map(c => c.x! + c.width!)), height: Math.max(...children.map(c => c.y! + c.height!)) };
}

/**
 * Places the nodes in layers (with ELK), draws them sized to their labels, and joins them with right-angled arrows; a mind map
 * is placed round its centre instead, with straight lines.
 * `taken` (ids already on the canvas) makes it put a prefix in front of its ids if any would clash.
 */
export async function layoutDiagram(spec: DiagramSpec, taken: ReadonlySet<string> = new Set(), targets: ReadonlyMap<string, string> = new Map()): Promise<LaidOutDiagram> {
  const mindmap = spec.type === 'mindmap';
  const lanes = spec.type === 'swimlane';
  const drawn = plan(mindmap ? { ...spec, groups: [] } : lanes ? laned(spec) : spec);
  const warnings = [...drawn.warnings];
  if (mindmap && spec.groups?.length) warnings.push('A mind map has no groups: they were left out');
  const laneIds = new Set(spec.groups?.map(g => g.id));
  if (lanes) for (const group of spec.groups ?? []) for (const member of group.nodes) if (laneIds.has(member) && !spec.nodes.some(n => n.id === member)) warnings.push(`A lane holds no groups: "${member}" was not put inside "${group.label}"`);
  const tree = mindmap ? mindTree(drawn.nodes, drawn.edges, warnings) : undefined;
  if (tree) drawn.nodes = tree.nodes;
  // A dashed branch leads to something planned or uncertain: its node is drawn dashed and unfilled too.
  const planned = new Set(tree ? drawn.edges.filter(e => tree.branches.has(e) && e.style && e.style !== 'solid').map(e => e.to) : []);
  const prefix = choosePrefix(drawn.ids, taken, spec.idPrefix, warnings);
  const grouped = new Map<string, string>();
  for (const group of drawn.groups) for (const member of group.nodes) grouped.set(member, group.zone);
  const sized = new Map(drawn.nodes.map(n => [n.id, sizeNode(n, prefix, drawn.parts.get(n.id))]));
  const spacing = spec.spacing ?? 60;
  // An arrow's label sits on it, so side-by-side layers need room for the longest one.
  const star = starOf(drawn, spec.direction);
  const sideways = lanes || spec.direction === 'right' || !!star;
  const labelRoom = sideways ? widest(drawn.edges.map(e => e.label ?? '')) * SMALL * CHAR_EM : 0;
  const spacingOptions = { 'elk.spacing.nodeNode': String(spacing), 'elk.layered.spacing.nodeNodeBetweenLayers': String(Math.ceil(spacing + 30 + labelRoom)) };
  // Room round a node for the arrow that loops from it to itself, the same on both sides so its other arrows stay straight.
  const looped = new Set(drawn.edges.filter(e => e.from === e.to && !e.fromColumn).map(e => `${prefix}${e.from}`));
  const room = (id: string): { x: number; y: number } => (looped.has(id) ? { x: LOOP_ROOM, y: LOOP_ROOM } : { x: 0, y: 0 });
  const toElk = (id: string): ElkNode => ({ id: `${prefix}${id}`, width: sized.get(id)!.width + 2 * room(`${prefix}${id}`).x, height: sized.get(id)!.height + 2 * room(`${prefix}${id}`).y });
  const groupIds = drawn.groups.map(g => `${prefix}${g.zone}`);
  const zoneNamed = new Map(drawn.groups.map(g => [g.zone, g]));
  // A zone is at least as wide as its title, even when all it holds is a marker.
  const toZone = (g: Plan['groups'][number]): ElkNode => {
    const members = g.nodes.map(member => (zoneNamed.has(member) ? toZone(zoneNamed.get(member)!) : toElk(member)));
    const widestMember = Math.max(...members.map(m => m.minWidth ?? m.width!));
    const title = Math.ceil(g.label.length * ZONE_FONT * CHAR_EM) + 28;
    const side = Math.max(GROUP_PAD.side, Math.ceil((title - widestMember) / 2));
    return {
      id: `${prefix}${g.zone}`, children: members, minWidth: Math.max(title, widestMember + 2 * GROUP_PAD.side),
      layoutOptions: { ...spacingOptions, 'elk.padding': `[top=${GROUP_PAD.top},left=${side},bottom=${GROUP_PAD.bottom},right=${side}]` }
    };
  };
  const children: ElkNode[] = [
    ...drawn.groups.filter(g => !grouped.has(g.zone)).map(toZone),
    ...drawn.nodes.filter(n => !grouped.has(n.id)).map(n => toElk(n.id))
  ];
  // ELK is not asked to lay out an edge from a table to itself (two of its columns): it only joins two rows of one card.
  const joins: LayoutEdge[] = drawn.edges.filter(e => e.from !== e.to).map((e, i) => {
    // Layers run from the source of an edge to its target, so an edge turned round puts its table on the hub's other side.
    const [a, b] = [star?.get(e.from), star?.get(e.to)];
    // A supertype goes above its subtypes, so the edge to it is turned round too.
    const turned = (a === 2 && b === 1) || (a === 1 && b === 0) || e.relation === 'inheritance' || e.relation === 'implementation';
    const [from, to] = turned ? [e.to, e.from] : [e.from, e.to];
    return { id: `e${i}`, sources: [`${prefix}${from}`], targets: [`${prefix}${to}`] };
  });
  // A lane's name runs down its left side, clear of the arrows between lanes.
  const head = Math.ceil(widest(drawn.groups.map(g => g.label)) * ZONE_FONT * CHAR_EM) + 48;
  const graph: ElkNode = lanes ? swimlanes(drawn.groups.map(g => ({ id: `${prefix}${g.zone}`, nodes: g.nodes.map(n => `${prefix}${n}`) })),
    id => toElk(id.slice(prefix.length)) as { width: number; height: number }, drawn.edges.map(e => ({ from: `${prefix}${e.from}`, to: `${prefix}${e.to}` })), { gap: Math.max(spacing, Math.ceil(labelRoom) + 40), head })
    : tree ? radialGraph(radialPositions(tree, sized), sized, prefix) : await layoutPacked(children, joins, (some, edges) => engine().layout({
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': sideways ? 'RIGHT' : 'DOWN',
      'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      ...spacingOptions,
      // A state machine has cycles; it reads from its first states down, not from wherever the engine breaks one.
      ...(drawn.nodes.some(n => n.kind === 'state') ? { 'elk.layered.cycleBreaking.strategy': 'MODEL_ORDER' } : {}),
      'elk.edgeRouting': 'ORTHOGONAL'
    },
    children: some,
    edges
  }), spacing, GROUP_PAD);

  const linkOf = new Map<string, string>();
  const evidenceOf = new Map(drawn.nodes.flatMap(n => (n.evidence ? [[`${prefix}${n.id}`, n.evidence] as const] : [])));
  const named = drawn.nodes.map(n => ({ id: n.id, label: n.label, element: `${prefix}${n.id}` }));
  for (const node of drawn.nodes) {
    if (node.link === undefined) continue;
    const target = resolveLink(node.link, named, targets);
    if (target) linkOf.set(`${prefix}${node.id}`, linkTo(target));
    else warnings.push(`The link of "${node.id}" was left out: "${node.link}" is not a node of this diagram, a frame or an element on the canvas`);
  }
  const elements: DiagramElement[] = [];
  const shapes: Record<string, string> = {};
  const zones: DiagramElement[] = [];
  const place = (node: ElkNode, ox: number, oy: number): void => {
    const [x, y] = [ox + (node.x ?? 0), oy + (node.y ?? 0)];
    const groupAt = groupIds.indexOf(node.id);
    if (groupAt >= 0) {
      const group = drawn.groups[groupAt]!;
      const color = PALETTE[group.color ?? 'gray'];
      zones.push({ id: node.id, type: 'rectangle', x, y, width: node.width ?? 0, height: node.height ?? 0, backgroundColor: color.fill, strokeColor: color.stroke, fillStyle: 'solid', opacity: 40, strokeStyle: 'dashed', roughness: 0, ...intent({ group: group.zone, ...(lanes ? { lane: 'true' } : {}) }) });
      // The size is given: the server does not measure text, and the router needs it to keep arrows off the title.
      zones.push({ id: `${prefix}${group.zoneLabel}`, type: 'text', x: x + 14, y: lanes ? y + ((node.height ?? 0) - ZONE_FONT * LINE_EM) / 2 : y + 10, width: Math.ceil(group.label.length * ZONE_FONT * CHAR_EM), height: Math.ceil(ZONE_FONT * LINE_EM), text: group.label, fontSize: ZONE_FONT, strokeColor: color.stroke, ...intent({ part: 'label', group: group.zone }) });
      for (const child of node.children ?? []) place(child, x, y);
      return;
    }
    const parts = sized.get(node.id.slice(prefix.length))!.build(x + room(node.id).x, y + room(node.id).y);
    const shape = parts.find(e => e.id === node.id)!;
    if (tree) {
      const own = node.id.slice(prefix.length);
      shape.customData = asMapNode(shape, own === tree.root ? 'root' : 'node').customData;
    }
    if (linkOf.has(node.id)) shape.link = linkOf.get(node.id);
    if (evidenceOf.has(node.id)) shape.customData = { ...(shape.customData as object), evidence: evidenceOf.get(node.id) };
    elements.push(...(planned.has(node.id.slice(prefix.length)) ? parts.map(asPlanned) : parts));
    shapes[node.id.slice(prefix.length)] = node.id;
  };
  for (const child of graph.children ?? []) place(child, 0, 0);

  // An arrow from a shape to itself is drawn first, so that the others are routed clear of its loop.
  drawn.edges.sort((a, b) => Number(b.from === b.to) - Number(a.from === a.to));
  // The shape an arrow joins: the table, or the row of the column.
  const endOf = (node: string, column: string | undefined): string =>
    column === undefined ? `${prefix}${node}` : rowId(`${prefix}${node}`, drawn.nodes.find(n => n.id === node)!.rows!.findIndex(row => row.name === column));
  const arrows = drawn.edges.map((edge): DiagramElement => ({
    type: 'arrow', x: 0, y: 0, startElementId: endOf(edge.from, edge.fromColumn), endElementId: endOf(edge.to, edge.toColumn), elbowed: !tree, ...edgeHeads(edge),
    ...(tree ? { strokeColor: PALETTE[drawn.nodes.find(n => n.id === edge.to)!.color!].stroke } : {}),
    ...(edge.label ? { text: edge.label, fontSize: SMALL } : {}),
    ...(edge.style && (edge.style !== 'solid' || edge.relation) ? { strokeStyle: edge.style } : {})
  }));
  // The arrows are in the order of the edges.
  arrows.forEach((arrow, i) => { const evidence = drawn.edges[i]!.evidence; if (evidence) arrow.customData = { ...(arrow.customData as object), evidence }; });
  return { warnings, idPrefix: prefix, elements: [...zones, ...elements, ...arrows], shapes, width: Math.ceil(graph.width ?? 0), height: Math.ceil(graph.height ?? 0) };
}
