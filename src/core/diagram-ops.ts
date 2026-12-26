import { z } from 'zod';
import { batchCreateElementsStrict, getElements, sendMermaid } from './canvas-client.js';
import { CARDINALITIES, layoutDiagram, RELATIONS } from './diagram-layout.js';
import type { EdgeCardinality } from './diagram-layout.js';
import { layoutSequence } from './sequence-layout.js';
import { layoutGantt } from './gantt-layout.js';
import { diffDiagram, extractDiagram, toMermaid } from './diagram-extract.js';
import { checkLayout } from './layout-check.js';
import { parseFlowchart } from './mermaid-flowchart.js';
import { isEr, parseEr } from './mermaid-er.js';
import { isSequence, parseSequence } from './mermaid-sequence.js';
import { frameScope, growFrame, intoFrame } from './frame-ops.js';
import { linkTargets } from './links.js';
import { prepareElement } from './normalize.js';
import { EvidenceSchema } from './evidence.js';

const COLORS = z.enum(['blue', 'green', 'red', 'purple', 'orange', 'cyan', 'gray']);
export const CardinalitySchema = z.object({ from: z.enum(CARDINALITIES).optional(), to: z.enum(CARDINALITIES).optional() });
const NAME = z.string().regex(/^[A-Za-z0-9_.-]+$/).max(60);
const MAX_NODES = 100;
const MAX_EDGES = 200;
const MAX_NODE_LABEL = 200;
export const MAX_ROWS = 60;
const MAX_ROW_NAME = 80;
const MAX_ROW_VALUE = 120;
const MAX_MARKER = 8;
export const COLUMN_REFS = { fromColumn: z.string().max(MAX_ROW_NAME).optional(), toColumn: z.string().max(MAX_ROW_NAME).optional() };
const MAX_EDGE_LABEL = 60;
export const MAX_DESCRIPTION = 4000;
export const RowSchema = z.object({ name: z.string().max(MAX_ROW_NAME), value: z.string().max(MAX_ROW_VALUE).optional(), marker: z.string().max(MAX_MARKER).optional() });
const COORDINATE = z.number().transform(v => Math.max(-20000, Math.min(20000, v)));

// The layout runs in the server's own process and blocks it while it works: the counts below keep that to about a second.
export const DiagramArgs = z.object({
  type: z.enum(['flow', 'sequence', 'mindmap', 'swimlane', 'gantt']).optional(),
  nodes: z.array(z.object({
    id: NAME,
    label: z.string().max(MAX_NODE_LABEL).optional(),
    kind: z.enum(['box', 'decision', 'terminator', 'database', 'queue', 'cloud', 'person', 'note', 'table', 'step', 'json', 'class', 'state', 'start', 'end']).optional(),
    rows: z.array(RowSchema).max(MAX_ROWS).optional(),
    json: z.unknown().optional(),
    color: COLORS.optional(),
    start: z.string().date().optional(),
    days: z.number().int().min(0).max(3650).optional(),
    number: z.union([z.number(), z.string().max(10)]).optional(),
    link: z.string().max(80).optional(),
    evidence: EvidenceSchema.optional(),
    description: z.string().max(MAX_DESCRIPTION).optional()
  })).min(1).max(MAX_NODES),
  edges: z.array(z.object({ from: z.string().max(60), to: z.string().max(60), label: z.string().max(MAX_EDGE_LABEL).optional(), style: z.enum(['solid', 'dashed', 'dotted']).optional(), cardinality: CardinalitySchema.optional(), relation: z.enum(RELATIONS).optional(), ...COLUMN_REFS, evidence: EvidenceSchema.optional() })).max(MAX_EDGES).optional(),
  groups: z.array(z.object({ id: NAME.optional(), label: z.string().max(80), nodes: z.array(z.string().max(60)).min(1).max(100), color: COLORS.optional() })).max(20).optional(),
  direction: z.enum(['right', 'down']).optional(),
  spacing: z.number().min(20).max(200).optional(),
  idPrefix: z.string().regex(/^[A-Za-z0-9_.-]{0,20}$/).optional(),
  x: COORDINATE.optional(),
  y: COORDINATE.optional(),
  frame: z.string().optional()
});

/** Lays a described diagram out and draws it: on a frame (positions relative to it) or to the right of what is there. */
export async function drawDiagram(args: unknown) {
  const { x, y, frame: frameRef, type, ...spec } = DiagramArgs.parse(args);
  const scope = frameRef === undefined ? undefined : await frameScope(frameRef);
  const existing = await getElements();
  const taken = new Set(existing.map(e => e.id));
  const laid = type === 'sequence' ? layoutSequence(spec, taken) : type === 'gantt' ? layoutGantt(spec, taken)
    : await layoutDiagram({ ...spec, ...(type === 'mindmap' || type === 'swimlane' ? { type } : {}) }, taken, linkTargets(existing));
  const right = existing.length ? Math.max(...existing.map(e => e.x + (e.width ?? 0))) + 120 : 0;
  const [ox, oy] = scope ? [x ?? 40, y ?? 40] : [x ?? right, y ?? (existing.length ? Math.min(...existing.map(e => e.y)) : 0)];
  // An arrow joined to shapes has its position worked out from its ends; any other element is moved.
  const placed = laid.elements.map(e => (e.type === 'arrow' && e.startElementId ? e : { ...e, x: e.x + ox, y: e.y + oy }));
  for (const node of spec.nodes) {
    const shape = node.description ? placed.find(e => e.id === laid.shapes[node.id]) : undefined;
    if (shape) shape.customData = { ...(shape.customData as object), description: node.description };
  }
  const created = await batchCreateElementsStrict(placed.map(e => prepareElement(scope ? intoFrame(e, scope) : e)));
  const frameGrew = scope ? await growFrame(scope, created) : undefined;
  const made = new Set(created.map(e => e.id));
  const found = checkLayout(await getElements()).issues.filter(i => i.ids.some(id => made.has(id)));
  // A crossing the router left is not something the caller can fix by routing again: it is a note, not a to-do.
  const crossings = found.filter(i => i.kind === 'crossing-arrows').length;
  const issues = found.filter(i => i.kind !== 'crossing-arrows').slice(0, 10);
  const grew = frameGrew ? `The frame grew to ${frameGrew.to.width}x${frameGrew.to.height} to hold the diagram, which is fine to leave. For a narrower one, delete_elements its ids and draw again with direction "down".` : '';
  const notes = [grew, crossings ? `${crossings} arrow crossing(s) the layout could not avoid: leave them and say so, do not redraw arrows by hand.` : ''].filter(Boolean).join(' ');
  return { success: true, count: created.length, ids: created.map(e => e.id), ...(laid.warnings.length ? { warnings: laid.warnings } : {}), ...(laid.idPrefix ? { idPrefix: laid.idPrefix } : {}), shapes: laid.shapes, size: { width: laid.width, height: laid.height }, ...(frameGrew ? { frameGrew } : {}), ...(issues.length ? { issues } : {}), ...(notes ? { note: notes } : {}) };
}

// The whole canvas, or one frame and what is on it.
async function canvasElements(frameRef: string | undefined) {
  const all = await getElements();
  const scope = frameRef === undefined ? undefined : (await frameScope(frameRef)).frame;
  return scope ? all.filter(e => e.id === scope.id || e.frameId === scope.id) : all;
}

/** What the canvas (or one frame) says: its nodes, edges and groups as the diagram's Intent, read from the elements. */
export async function extractFromCanvas(args: unknown) {
  const { frame: frameRef, format } = z.object({ frame: z.string().optional(), format: z.enum(['json', 'mermaid']).optional() }).parse(args ?? {});
  const diagram = extractDiagram(await canvasElements(frameRef));
  return format === 'mermaid'
    ? { mermaid: toMermaid(diagram), warnings: diagram.warnings }
    : diagram;
}

const DefinitionArgs = z.object({
  nodes: z.array(z.object({ id: z.string().max(80), label: z.string().max(200).optional(), kind: z.string().max(30).optional(), start: z.string().max(10).optional(), days: z.number().optional() })).max(300).optional(),
  edges: z.array(z.object({ from: z.string().max(80), to: z.string().max(80), label: z.string().max(100).optional(), style: z.string().max(10).optional(), cardinality: CardinalitySchema.optional(), relation: z.enum(RELATIONS).optional(), ...COLUMN_REFS })).max(600).optional(),
  groups: z.array(z.object({ id: z.string().max(80).optional(), label: z.string().max(100), nodes: z.array(z.string().max(80)).max(300) })).max(40).optional(),
  mermaid: z.string().max(100000).optional(),
  frame: z.string().optional()
}).refine(args => args.nodes !== undefined || args.mermaid !== undefined, 'Give the definition as nodes (with edges and groups) or as mermaid text');

/** What differs between a definition of the diagram and what the canvas shows: missing, extra, changed, reversed. */
export async function diffAgainstCanvas(args: unknown) {
  const { frame: frameRef, mermaid, ...given } = DefinitionArgs.parse(args);
  if (mermaid !== undefined && /^\s*gantt\b/.test(mermaid)) throw new Error('A Mermaid gantt chart is not read: give the tasks as nodes, with start and days');
  const er = mermaid !== undefined && isEr(mermaid);
  const parsed = mermaid === undefined ? undefined : isSequence(mermaid) ? parseSequence(mermaid) : er ? parseEr(mermaid) : parseFlowchart(mermaid);
  // An ER diagram on the canvas may be drawn by the converter, whose entities are plain boxes: kinds are not compared.
  const definition = parsed ? { ...parsed, looseStyle: true, ...(er ? { nodes: parsed.nodes.map(({ id, label }) => ({ id, label })) } : {}) } : { nodes: given.nodes ?? [], edges: given.edges, groups: given.groups };
  const canvas = extractDiagram(await canvasElements(frameRef));
  const warnings = [...(parsed?.warnings ?? []), ...canvas.warnings];
  return { ...diffDiagram(canvas, definition), ...(warnings.length ? { warnings } : {}) };
}

// Room is left for the number added when two nodes end up with the same id.
const safeId = (id: string): string => id.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 54) || 'n';

interface Parsed {
  nodes: Array<{ id: string; label?: string; rows?: Array<{ name: string; value?: string; marker?: string }> }>;
  edges?: Array<{ from: string; to: string; label?: string; style?: string; cardinality?: EdgeCardinality }>;
  warnings: string[];
}

// Draws what a Mermaid reader found with our own layout, within the layout's limits: what does not fit is shortened (and reported) or refused.
async function drawParsed(type: 'sequence' | 'flow', parsed: Parsed, config: Record<string, unknown> | undefined, what: { name: string; nodes: string; edges: string }) {
  const edges = parsed.edges ?? [];
  if (parsed.nodes.length === 0) throw new Error(`The ${what.name} has no ${what.nodes}`);
  if (parsed.nodes.length > MAX_NODES || edges.length > MAX_EDGES) throw new Error(`A ${what.name} can have at most ${MAX_NODES} ${what.nodes} and ${MAX_EDGES} ${what.edges} (this one has ${parsed.nodes.length} and ${edges.length})`);
  const warnings = [...parsed.warnings];
  if (config && Object.keys(config).length > 0) warnings.push(`config does not apply to a ${what.name} and was ignored`);
  let shortened = 0;
  const clamp = (text: string, max: number): string => {
    if (text.length <= max) return text;
    shortened++;
    return `${text.slice(0, max - 1)}…`;
  };
  const ids = new Map<string, string>();
  const used = new Set<string>();
  for (const node of parsed.nodes) {
    let id = safeId(node.id);
    for (let n = 2; used.has(id); n++) id = `${safeId(node.id)}-${n}`;
    used.add(id);
    ids.set(node.id, id);
  }
  const drawn = await drawDiagram({
    type,
    nodes: parsed.nodes.map(node => ({
      id: ids.get(node.id)!, label: clamp(node.label ?? node.id, MAX_NODE_LABEL),
      ...(node.rows ? { kind: 'table', rows: node.rows.slice(0, MAX_ROWS).map(row => ({ name: clamp(row.name, MAX_ROW_NAME), ...(row.value ? { value: clamp(row.value, MAX_ROW_VALUE) } : {}), ...(row.marker ? { marker: row.marker.slice(0, MAX_MARKER) } : {}) })) } : {})
    })),
    edges: edges.map(edge => ({ ...edge, from: ids.get(edge.from)!, to: ids.get(edge.to)!, ...(edge.label ? { label: clamp(edge.label, MAX_EDGE_LABEL) } : {}) }))
  });
  const overRows = parsed.nodes.filter(node => (node.rows?.length ?? 0) > MAX_ROWS).length;
  if (overRows) warnings.push(`${overRows} table${overRows === 1 ? ' has' : 's have'} more than ${MAX_ROWS} attributes; the rest are left out`);
  if (shortened) warnings.push(`${shortened} label${shortened === 1 ? ' was' : 's were'} shortened to fit`);
  warnings.push(...(drawn.warnings ?? []));
  return { success: true, count: drawn.count, shapes: drawn.shapes, ...(warnings.length ? { warnings } : {}) };
}

/** Mermaid text onto the canvas: a sequence or ER diagram gets our own layout (messages stay attached, relationships get crow's feet), anything else is converted by the server. */
export async function importMermaid(mermaidDiagram: string, config?: Record<string, unknown>) {
  if (isSequence(mermaidDiagram)) {
    return {
      ...await drawParsed('sequence', parseSequence(mermaidDiagram), config, { name: 'sequence diagram', nodes: 'participants', edges: 'messages' }),
      message: 'Drew the sequence diagram with its own layout, so every message stays attached to its lifelines.'
    };
  }
  if (isEr(mermaidDiagram)) {
    return {
      ...await drawParsed('flow', parseEr(mermaidDiagram), config, { name: 'ER diagram', nodes: 'entities', edges: 'relationships' }),
      message: 'Drew the ER diagram as tables with its own layout; each relationship has a crow\'s foot for its cardinality.'
    };
  }
  return sendMermaid(mermaidDiagram, config);
}
