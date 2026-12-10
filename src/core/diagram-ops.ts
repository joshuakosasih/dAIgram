import { z } from 'zod';
import { batchCreateElementsStrict, getElements, sendMermaid } from './canvas-client.js';
import { layoutDiagram } from './diagram-layout.js';
import { layoutSequence } from './sequence-layout.js';
import { diffDiagram, extractDiagram, toMermaid } from './diagram-extract.js';
import { checkLayout } from './layout-check.js';
import { parseFlowchart } from './mermaid-flowchart.js';
import { isSequence, parseSequence } from './mermaid-sequence.js';
import { frameScope, growFrame, intoFrame } from './frame-ops.js';
import { prepareElement } from './normalize.js';

const COLORS = z.enum(['blue', 'green', 'red', 'purple', 'orange', 'cyan', 'gray']);
const NAME = z.string().regex(/^[A-Za-z0-9_.-]+$/).max(60);
const MAX_PARTICIPANTS = 100;
const MAX_MESSAGES = 200;
const MAX_NODE_LABEL = 200;
const MAX_EDGE_LABEL = 60;
const COORDINATE = z.number().transform(v => Math.max(-20000, Math.min(20000, v)));

// The layout runs in the server's own process and blocks it while it works: the counts below keep that to about a second.
export const DiagramArgs = z.object({
  type: z.enum(['flow', 'sequence']).optional(),
  nodes: z.array(z.object({
    id: NAME,
    label: z.string().max(MAX_NODE_LABEL).optional(),
    kind: z.enum(['box', 'decision', 'terminator', 'database', 'note', 'table', 'step', 'json']).optional(),
    rows: z.array(z.object({ name: z.string().max(80), value: z.string().max(120).optional(), marker: z.string().max(8).optional() })).max(60).optional(),
    json: z.unknown().optional(),
    color: COLORS.optional(),
    number: z.union([z.number(), z.string().max(10)]).optional()
  })).min(1).max(MAX_PARTICIPANTS),
  edges: z.array(z.object({ from: z.string().max(60), to: z.string().max(60), label: z.string().max(MAX_EDGE_LABEL).optional(), style: z.enum(['solid', 'dashed', 'dotted']).optional() })).max(MAX_MESSAGES).optional(),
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
  const laid = type === 'sequence' ? layoutSequence(spec, taken) : await layoutDiagram(spec, taken);
  const right = existing.length ? Math.max(...existing.map(e => e.x + (e.width ?? 0))) + 120 : 0;
  const [ox, oy] = scope ? [x ?? 40, y ?? 40] : [x ?? right, y ?? (existing.length ? Math.min(...existing.map(e => e.y)) : 0)];
  // An arrow joined to shapes has its position worked out from its ends; any other element is moved.
  const placed = laid.elements.map(e => (e.type === 'arrow' && e.startElementId ? e : { ...e, x: e.x + ox, y: e.y + oy }));
  const created = await batchCreateElementsStrict(placed.map(e => prepareElement(scope ? intoFrame(e, scope) : e)));
  const frameGrew = scope ? await growFrame(scope, created) : undefined;
  const made = new Set(created.map(e => e.id));
  const issues = checkLayout(await getElements()).issues.filter(i => i.ids.some(id => made.has(id))).slice(0, 10);
  return { success: true, count: created.length, ...(laid.warnings.length ? { warnings: laid.warnings } : {}), ...(laid.idPrefix ? { idPrefix: laid.idPrefix } : {}), shapes: laid.shapes, size: { width: laid.width, height: laid.height }, ...(frameGrew ? { frameGrew } : {}), ...(issues.length ? { issues } : {}) };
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
  nodes: z.array(z.object({ id: z.string().max(80), label: z.string().max(200).optional(), kind: z.string().max(30).optional() })).max(300).optional(),
  edges: z.array(z.object({ from: z.string().max(80), to: z.string().max(80), label: z.string().max(100).optional(), style: z.string().max(10).optional() })).max(600).optional(),
  groups: z.array(z.object({ id: z.string().max(80).optional(), label: z.string().max(100), nodes: z.array(z.string().max(80)).max(300) })).max(40).optional(),
  mermaid: z.string().max(100000).optional(),
  frame: z.string().optional()
}).refine(args => args.nodes !== undefined || args.mermaid !== undefined, 'Give the definition as nodes (with edges and groups) or as mermaid text');

/** What differs between a definition of the diagram and what the canvas shows: missing, extra, changed, reversed. */
export async function diffAgainstCanvas(args: unknown) {
  const { frame: frameRef, mermaid, ...given } = DefinitionArgs.parse(args);
  const parsed = mermaid === undefined ? undefined : isSequence(mermaid) ? parseSequence(mermaid) : parseFlowchart(mermaid);
  const definition = parsed ? { ...parsed, looseStyle: true } : { nodes: given.nodes ?? [], edges: given.edges, groups: given.groups };
  const canvas = extractDiagram(await canvasElements(frameRef));
  const warnings = [...(parsed?.warnings ?? []), ...canvas.warnings];
  return { ...diffDiagram(canvas, definition), ...(warnings.length ? { warnings } : {}) };
}

// Room is left for the number added when two participants end up with the same id.
const safeId = (id: string): string => id.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 54) || 'p';

/** Mermaid text onto the canvas: a sequence diagram gets our own layout (its messages stay attached), anything else is converted by the server. */
export async function importMermaid(mermaidDiagram: string, config?: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!isSequence(mermaidDiagram)) return { ...(await sendMermaid(mermaidDiagram, config)) };
  const parsed = parseSequence(mermaidDiagram);
  const edges = parsed.edges ?? [];
  if (parsed.nodes.length === 0) throw new Error('The sequence diagram has no participants');
  if (parsed.nodes.length > MAX_PARTICIPANTS || edges.length > MAX_MESSAGES) throw new Error(`A sequence diagram can have at most ${MAX_PARTICIPANTS} participants and ${MAX_MESSAGES} messages (this one has ${parsed.nodes.length} and ${edges.length})`);
  const warnings = [...parsed.warnings];
  if (config && Object.keys(config).length > 0) warnings.push('config does not apply to a sequence diagram and was ignored');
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
    type: 'sequence',
    nodes: parsed.nodes.map(node => ({ id: ids.get(node.id)!, label: clamp(node.label ?? node.id, MAX_NODE_LABEL) })),
    edges: edges.map(edge => ({ ...edge, from: ids.get(edge.from)!, to: ids.get(edge.to)!, ...(edge.label ? { label: clamp(edge.label, MAX_EDGE_LABEL) } : {}) }))
  });
  if (shortened) warnings.push(`${shortened} label${shortened === 1 ? ' was' : 's were'} shortened to fit`);
  warnings.push(...((drawn.warnings as string[] | undefined) ?? []));
  return { success: true, count: drawn.count, shapes: drawn.shapes, ...(warnings.length ? { warnings } : {}), message: 'Drew the sequence diagram with its own layout, so every message stays attached to its lifelines.' };
}
