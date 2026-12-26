import { z } from 'zod';
import type { ServerElement } from '../types.js';
import {
  batchCreateElementsStrict, getElements, routeArrowsStrict, saveSnapshot, selectElements, updateElementStrict
} from './canvas-client.js';
import { deleteElements, fitToText } from './bulk-ops.js';
import { CardinalitySchema, COLUMN_REFS, DiagramArgs, MAX_ROWS, RowSchema } from './diagram-ops.js';
import { EvidenceSchema, type Evidence } from './evidence.js';
import { buildNode, edgeHeads, wrapDecision, COLOR_NAMES, PALETTE, RELATIONS, rowId } from './diagram-layout.js';
import { linkTargets, linkTo, norm, resolveLink } from './links.js';
import { planRows, shiftTable, type TablePlan } from './diagram-table.js';
import { isShapeKind } from './shapes.js';
import type { ColorName, Sized } from './diagram-layout.js';
import { extractDiagram } from './diagram-extract.js';
import type { ExtractedDiagram, ExtractedEdge, ExtractedNode } from './diagram-extract.js';
import { centreIn, crowding, findNode, meets, pushedDown, placeInLane, GROUP_PAD, ZONE_TITLE, inside, mentions, placeNode, SEQUENCE_UNSUPPORTED, GANTT_UNSUPPORTED } from './diagram-update.js';
import type { Anchor, Box, Changed } from './diagram-update.js';
import { frameScope, growFrame } from './frame-ops.js';
import { asMapNode, asPlanned, branchColor, placeOutward } from './mindmap-layout.js';
import { arrowEnds, fittedSize, pathOf } from './layout-check.js';
import { prepareElement, prepareElementUpdate } from './normalize.js';

const ARROW_ROOM = 12;
// The least a step keeps between itself and the edge of its lane.
const LANE_MARGIN = 8;
const REF = z.string().min(1).max(80);
const STYLE = z.enum(['solid', 'dashed', 'dotted']);
// A new node is described as layout_diagram describes one, plus the group it belongs to.
// An unknown key is refused, not dropped: a misspelt field would otherwise do nothing and report success.
const ROWS = z.array(RowSchema.strict()).max(MAX_ROWS);
const NewNode = DiagramArgs.shape.nodes.element.extend({ rows: ROWS.optional(), group: z.string().max(80).optional() }).strict();

const UpdateArgs = z.object({
  add: z.object({
    nodes: z.array(NewNode).max(30).optional(),
    edges: z.array(z.object({ from: REF, to: REF, label: z.string().max(60).optional(), style: STYLE.optional(), cardinality: CardinalitySchema.strict().optional(), relation: z.enum(RELATIONS).optional(), ...COLUMN_REFS, evidence: EvidenceSchema.optional() }).strict()).max(60).optional()
  }).strict().optional(),
  change: z.object({
    nodes: z.array(z.object({ node: REF, label: z.string().min(1).max(200).optional(), color: z.enum(Object.keys(PALETTE) as [ColorName, ...ColorName[]]).optional(), rows: ROWS.optional(), link: z.string().max(80).optional(), evidence: EvidenceSchema.optional() }).strict()).max(60).optional(),
    edges: z.array(z.object({ from: REF, to: REF, current: z.string().max(60).optional(), label: z.string().min(1).max(60).optional(), style: STYLE.optional(), evidence: EvidenceSchema.optional() }).strict()).max(60).optional()
  }).strict().optional(),
  remove: z.object({
    nodes: z.array(REF).max(60).optional(),
    edges: z.array(z.object({ from: REF, to: REF, current: z.string().max(60).optional() }).strict()).max(60).optional()
  }).strict().optional(),
  dryRun: z.boolean().optional(),
  frame: z.string().optional()
}).strict().refine(args => [args.add?.nodes, args.add?.edges, args.change?.nodes, args.change?.edges, args.remove?.nodes, args.remove?.edges].some(list => list?.length), 'Nothing to do: give add, change or remove');

// What an arrow or a node is called in a message.
const named = (node: ExtractedNode): string => `"${node.label || node.id}"`;
const boxOf = (e: ServerElement): Box => ({ x: e.x, y: e.y, width: e.width ?? 0, height: e.height ?? 0 });
const area = (box: Box): number => box.width * box.height;

// One arrow from a to b: with several, `current` (its label) says which.
function findEdge(canvas: ExtractedDiagram, from: ExtractedNode, to: ExtractedNode, current: string | undefined): ExtractedEdge {
  const between = canvas.edges.filter(edge => edge.from === from.id && edge.to === to.id);
  if (!between.length) {
    const back = canvas.edges.some(edge => edge.from === to.id && edge.to === from.id);
    throw new Error(`There is no arrow from ${named(from)} to ${named(to)}${back ? ` (there is one the other way, from ${named(to)} to ${named(from)})` : ''}`);
  }
  const picked = current === undefined ? between : between.filter(edge => norm(edge.label) === norm(current));
  if (picked.length === 1) return picked[0]!;
  throw new Error(picked.length
    ? `There are ${picked.length} arrows from ${named(from)} to ${named(to)} (labels: ${picked.map(edge => `"${edge.label ?? ''}"`).join(', ')}): say which with "current"`
    : `No arrow from ${named(from)} to ${named(to)} is labelled "${current}"`);
}

// `outside`: the node is on another frame than the one being changed.
interface End { id: string; fresh: boolean; node?: ExtractedNode; outside?: boolean }
interface Placed { box: Box; group?: string; sized: Sized }

/**
 * Changes the diagram on the canvas by what is asked: nodes and arrows added, a label or colour or line changed, nodes and
 * arrows removed, a table's rows set. Other shapes do not move, but for what a table
 * that grows would cover; a new node goes beside the one it connects to.
 */
export async function updateDiagram(args: unknown) {
  const { add, change, remove, dryRun, frame: frameRef } = UpdateArgs.parse(args);
  const scope = frameRef === undefined ? undefined : await frameScope(frameRef);
  const all = await getElements();
  const byElement = new Map(all.map(e => [e.id, e]));
  const inScope = new Set(scope ? all.filter(e => e.id === scope.frame.id || e.frameId === scope.frame.id).map(e => e.id) : all.map(e => e.id));
  const canvas = extractDiagram(all.filter(e => inScope.has(e.id)));
  const whole = scope ? extractDiagram(all) : canvas;
  const shapeById = new Map(whole.nodes.map(n => [n.id, n.element]));
  if (canvas.type === 'sequence') throw new Error(SEQUENCE_UNSUPPORTED);
  if (canvas.type === 'gantt') throw new Error(GANTT_UNSUPPORTED);
  const summary: string[] = [];
  const warnings: string[] = [];

  // Everything is worked out before anything is written, so a mistake in the request changes nothing.
  const removedNodes = new Map<string, ExtractedNode>();
  for (const ref of remove?.nodes ?? []) { const node = findNode(canvas, ref); removedNodes.set(node.id, node); }
  const removedArrows = new Set<string>();
  for (const node of removedNodes.values()) {
    const owned = new Set([node.element, ...Object.values(node.parts ?? {}), ...Object.values(node.columns ?? {}), ...(node.contents ?? [])]);
    const attached = all.filter(e => e.type === 'arrow' && arrowEnds(e).some(end => end && owned.has(end))).map(e => e.id);
    const outside = attached.find(id => !inScope.has(id));
    if (outside) throw new Error(`${named(node)} has an arrow that is not on this frame, so it cannot be removed from here`);
    attached.forEach(id => removedArrows.add(id));
    summary.push(`Removed ${named(node)}${attached.length ? ` and its ${attached.length} arrow${attached.length === 1 ? '' : 's'}` : ''}`);
  }
  for (const edge of remove?.edges ?? []) {
    const [from, to] = [findNode(canvas, edge.from), findNode(canvas, edge.to)];
    const found = findEdge(canvas, from, to, edge.current);
    if (!removedArrows.has(found.element)) summary.push(`Removed the arrow ${named(from)} → ${named(to)}`);
    removedArrows.add(found.element);
  }

  const live = (ref: string): ExtractedNode => {
    const node = findNode(canvas, ref);
    if (removedNodes.has(node.id)) throw new Error(`${named(node)} is being removed in the same request`);
    return node;
  };
  const labelChanges: Array<{ node: ExtractedNode; label: string }> = [];
  const colourChanges: Array<{ node: ExtractedNode; color: ColorName }> = [];
  const linkChanges: Array<{ node: ExtractedNode; link: string | null }> = [];
  const evidenceChanges: Array<{ element: string; evidence: Evidence }> = [];
  const targets = linkTargets(all);
  // An empty link takes it away; nodes added in this request can be linked to.
  const addedNodes = (add?.nodes ?? []).map(n => ({ id: n.id, label: n.label, element: n.id }));
  // This frame's nodes come first, as for an arrow's ends; those on other frames only when it has none of that name.
  const targetOf = (ref: string): string => {
    const here = [...canvas.nodes, ...addedNodes];
    const id = resolveLink(ref, here, targets) ?? resolveLink(ref, whole.nodes, targets);
    if (!id) throw new Error(`There is no node, frame or element "${ref}" to link to`);
    return id;
  };
  for (const edit of change?.nodes ?? []) {
    const node = live(edit.node);
    if (edit.label !== undefined && edit.label !== node.label) { labelChanges.push({ node, label: edit.label }); summary.push(`Renamed ${named(node)} to "${edit.label}"`); }
    if (edit.color) { colourChanges.push({ node, color: edit.color }); summary.push(`Made ${named(node)} ${edit.color}`); }
    if (edit.evidence) { evidenceChanges.push({ element: node.element, evidence: edit.evidence }); summary.push(`Set the evidence of ${named(node)}`); }
    if (edit.link !== undefined) {
      linkChanges.push({ node, link: edit.link === '' ? null : linkTo(targetOf(edit.link)) });
      summary.push(edit.link === '' ? `Took the link off ${named(node)}` : `Linked ${named(node)} to "${edit.link}"`);
    }
  }
  // Every id in use, so that nothing made here (a table's new row, a new node) takes one.
  const takenIds = new Set(all.map(e => e.id));
  const tables: Array<{ node: ExtractedNode; plan: TablePlan }> = [];
  for (const edit of change?.nodes ?? []) {
    if (!edit.rows) continue;
    const node = live(edit.node);
    if (tables.some(t => t.node.id === node.id)) throw new Error(`The rows of ${named(node)} are given twice`);
    // Rows are matched by name, so two of one name cannot be told apart.
    const names = edit.rows.map(row => row.name);
    const again = names.find((name, i) => names.indexOf(name) !== i);
    if (again !== undefined) throw new Error(`The table "${node.label || node.id}" has two columns named "${again}"`);
    const plan = planRows(all, node, edit.rows, edit.label ?? node.label, takenIds);
    tables.push({ node, plan });
    // New arrows are joined to the columns as they will be.
    node.columns = plan.columns;
    const gone = new Set(plan.removed);
    const lost = all.filter(e => e.type === 'arrow' && !removedArrows.has(e.id) && arrowEnds(e).some(end => end && gone.has(end))).map(e => e.id);
    if (lost.some(id => !inScope.has(id))) throw new Error(`A column of ${named(node)} has an arrow that is not on this frame, so it cannot be removed from here`);
    lost.forEach(id => removedArrows.add(id));
    const said = [
      plan.added.length ? `added ${plan.added.join(', ')}` : '',
      plan.dropped.length ? `removed ${plan.dropped.join(', ')}${lost.length ? ` and ${lost.length} arrow${lost.length === 1 ? '' : 's'}` : ''}` : '',
      plan.retyped.length ? `changed ${plan.retyped.join(', ')}` : ''
    ].filter(Boolean).join('; ');
    summary.push(`Set the columns of ${named(node)}${said ? `: ${said}` : ''}`);
  }
  const edgeChanges: Array<{ edge: ExtractedEdge; label?: string; style?: 'solid' | 'dashed' | 'dotted' }> = [];
  for (const edit of change?.edges ?? []) {
    const [from, to] = [live(edit.from), live(edit.to)];
    const edge = findEdge(canvas, from, to, edit.current);
    if (removedArrows.has(edge.element)) throw new Error(`The arrow ${named(from)} → ${named(to)} is being removed in the same request`);
    edgeChanges.push({ edge, label: edit.label, style: edit.style });
    if (edit.evidence) evidenceChanges.push({ element: edge.element, evidence: edit.evidence });
    summary.push(`Changed the arrow ${named(from)} → ${named(to)}${edit.label ? ` to say "${edit.label}"` : ''}${edit.style ? ` (${edit.style})` : ''}${edit.evidence ? ', with its evidence' : ''}`);
  }

  // New nodes are built now, so a clash of ids (with the canvas, with each other, with a card's parts) is found before any write.
  const newNodes = add?.nodes ?? [];
  const newIds = new Set(newNodes.map(n => n.id));
  const newLinks = new Map(newNodes.flatMap(n => (n.link === undefined ? [] : [[n.id, linkTo(targetOf(n.link))] as const])));
  const built = new Map<string, Sized>();
  // A mind map is known by its centre. A new node takes its parent's colour, or the next one when it starts a branch there.
  const centres = all.filter(e => inScope.has(e.id) && e.customData?.intent?.mindmap === 'root');
  const parentOf = (id: string): string | undefined => add?.edges?.find(e => e.to === id)?.from;
  const colors = new Map<string, ColorName>();
  // What belongs to a map is told node by node: another diagram may share the canvas. A new node does when its parent does.
  const isMapShape = (id: string): boolean => !!byElement.get(id)?.customData?.intent?.mindmap;
  const inMap = (ref: string, seen = new Set<string>()): boolean => {
    if (newNodes.some(n => n.id === ref)) {
      const parent = parentOf(ref);
      if (parent === undefined || seen.has(ref)) return false;
      return inMap(parent, seen.add(ref));
    }
    return mentions(canvas, ref) && isMapShape(findNode(canvas, ref).element);
  };
  // Without its centre there is no outward to grow in, so what is left is drawn on like any diagram.
  const mapped = new Set(centres.length ? newNodes.filter(n => inMap(n.id)).map(n => n.id) : []);
  if (centres.length) {
    const branches = new Map(centres.map(c => [c.id, canvas.edges.filter(e => canvas.nodes.find(n => n.id === e.from)?.element === c.id).length]));
    const colorOf = (ref: string): ColorName | undefined => {
      if (colors.has(ref)) return colors.get(ref);
      const fresh = newNodes.find(n => n.id === ref);
      if (!fresh) {
        const found = byElement.get(findNode(canvas, ref).element)!;
        if (branches.has(found.id)) { const next = branches.get(found.id)!; branches.set(found.id, next + 1); return branchColor(next); }
        // The box of a cylinder or a cloud is not drawn, so its colour is read off the branch line that ends on it.
        const line = canvas.edges.find(e => shapeById.get(e.to) === found.id);
        const strokes = [found.strokeColor, line && byElement.get(line.element)?.strokeColor];
        return COLOR_NAMES.find(name => strokes.includes(PALETTE[name].stroke));
      }
      const color = fresh.color ?? colorOf(parentOf(ref)!);
      if (color) colors.set(ref, color);
      return color;
    };
    for (const node of newNodes) if (mapped.has(node.id)) colorOf(node.id);
  }
  const planned = new Set((add?.edges ?? []).filter(e => e.style && e.style !== 'solid' && mapped.has(e.to)).map(e => e.to));
  for (const node of newNodes) {
    if (built.has(node.id)) throw new Error(`The id "${node.id}" is given to two new nodes`);
    const exists = canvas.nodes.find(n => n.id === node.id)?.label ?? (takenIds.has(node.id) ? node.id : undefined);
    if (exists !== undefined) throw new Error(`The id "${node.id}" is already used on the canvas ("${exists}"): use change to rename it, or pick another id`);
    const { group: _group, ...spec } = node;
    const plain = buildNode({ ...spec, ...(colors.has(node.id) ? { color: colors.get(node.id)! } : {}) }, takenIds);
    const sized: Sized = !mapped.has(node.id) ? plain : {
      ...plain,
      build: (x, y) => plain.build(x, y).map(e => (planned.has(node.id) ? asPlanned(e) : e)).map(e => (e.id === node.id ? asMapNode(e, 'node') : e))
    };
    built.set(node.id, sized);
    sized.build(0, 0).forEach(e => takenIds.add(e.id!));
    summary.push(`Added "${node.label ?? node.id}"${node.kind && node.kind !== 'box' ? ` (${node.kind})` : ''}`);
  }
  // On a frame, a new arrow may also end at a node on another frame; that arrow then belongs to the canvas, not to either frame.
  const endOf = (ref: string): End => {
    if (built.has(ref)) return { id: ref, fresh: true };
    if (scope && !mentions(canvas, ref)) {
      const node = findNode(whole, ref);
      return { id: node.id, fresh: false, node, outside: true };
    }
    return { id: live(ref).id, fresh: false, node: live(ref) };
  };
  const labelOf = (end: End): string => (end.node ? named(end.node) : `"${newNodes.find(n => n.id === end.id)?.label ?? end.id}"`);
  // The shape an arrow joins: the node, or the row of a column of a table that is drawn with its columns as shapes.
  const shapeOf = (end: End, column?: string): string => {
    if (column === undefined) return end.fresh ? end.id : end.node!.element;
    if (end.fresh) {
      const names = (newNodes.find(n => n.id === end.id)?.rows ?? []).map(row => row.name);
      if (!names.includes(column)) throw new Error(`${labelOf(end)} has no column "${column}": its columns are ${names.join(', ') || 'none'}`);
      return rowId(end.id, names.indexOf(column));
    }
    const columns = end.node!.columns;
    if (!columns) throw new Error(`${labelOf(end)} is not a table drawn with its columns, so an arrow can only join the table`);
    if (!columns[column]) throw new Error(`${labelOf(end)} has no column "${column}" drawn as a row: its columns are ${Object.keys(columns).join(', ')}`);
    return columns[column];
  };
  const newEdges = (add?.edges ?? []).flatMap(edge => {
    const [from, to] = [endOf(edge.from), endOf(edge.to)];
    const across = !!(from.outside || to.outside);
    if (across && (from.fresh || to.fresh || (from.outside && to.outside))) throw new Error(`An arrow to a node on another frame must join it to a node that is already on this frame (${labelOf(from)} → ${labelOf(to)})`);
    const [fromShape, toShape] = [shapeOf(from, edge.fromColumn), shapeOf(to, edge.toColumn)];
    // Ends are compared by their shapes: the same id can name two nodes on different frames, and `whole` numbers them apart.
    const there = !from.fresh && !to.fresh && whole.edges.some(e => !removedArrows.has(e.element) && shapeById.get(e.from) === from.node!.element && shapeById.get(e.to) === to.node!.element && norm(e.label) === norm(edge.label) && (e.fromColumn ?? '') === (edge.fromColumn ?? '') && (e.toColumn ?? '') === (edge.toColumn ?? ''));
    if (there) {
      warnings.push(`The arrow ${labelOf(from)} → ${labelOf(to)} is already there, so it was not added`);
      return [];
    }
    summary.push(`Connected ${labelOf(from)} → ${labelOf(to)}${edge.label ? ` ("${edge.label}")` : ''}`);
    return [{ ...edge, from, to, fromShape, toShape, across }];
  });

  // Where the new nodes go, and how the groups that hold them grow: also worked out before anything is written.
  const gone = new Set([...removedArrows, ...[...removedNodes.values()].flatMap(node => [node.element, ...Object.values(node.parts ?? {}), ...(node.contents ?? [])]), ...tables.flatMap(t => t.plan.removed)]);
  const remaining = all.filter(e => !gone.has(e.id));
  const zones = new Map(remaining.filter(e => e.customData?.intent?.group).map(e => [e.id, boxOf(e)]));
  const solid = remaining.filter(e => ['rectangle', 'diamond', 'ellipse', 'text', 'image'].includes(e.type) && !e.containerId && !e.customData?.intent?.group);
  const placed = new Map<string, Placed>();
  const grownZones = new Set<string>();
  const around = (zone: Box, inner: Box): Box => {
    // Growing upwards leaves room for the title as well, which goes with the top edge.
    const [x0, y0] = [Math.min(zone.x, inner.x - GROUP_PAD), inner.y - GROUP_PAD < zone.y ? Math.min(zone.y, inner.y - ZONE_TITLE) : zone.y];
    return { x: x0, y: y0, width: Math.max(zone.x + zone.width, inner.x + inner.width + GROUP_PAD) - x0, height: Math.max(zone.y + zone.height, inner.y + inner.height + GROUP_PAD) - y0 };
  };
  const isLane = (id: string): boolean => !!byElement.get(id)!.customData?.intent?.lane;
  // The lanes of the swimlane a lane is in: those stacked against it, as they were drawn.
  const lanesWith = (id: string): string[] => {
    if (!isLane(id)) return [];
    const found = new Set([id]);
    for (const at of found) {
      const a = byElement.get(at)!;
      for (const other of zones.keys()) {
        const b = byElement.get(other)!;
        if (isLane(other) && a.frameId === b.frameId && Math.abs(a.x - b.x) < 2 && (Math.abs(a.y + a.height! - b.y) < 2 || Math.abs(b.y + b.height! - a.y) < 2)) found.add(other);
      }
    }
    return [...found];
  };
  // The groups that change to hold `box`: the group itself and every group around it, each at its new size.
  const stretched = (zoneId: string, box: Box): Map<string, Box> => {
    const grown = new Map<string, Box>();
    const hold = (id: string, inner: Box): void => {
      const zone = grown.get(id) ?? zones.get(id)!;
      const reach = around(zone, inner);
      // A lane only gets longer: growing taller would run it over the lane next to it.
      const next = isLane(id) ? { ...reach, y: zone.y, height: zone.height } : reach;
      if (next.x === zone.x && next.y === zone.y && next.width === zone.width && next.height === zone.height) return;
      grown.set(id, next);
      for (const [other, outer] of zones) if (other !== id && inside(zones.get(id)!, outer)) hold(other, next);
    };
    hold(zoneId, box);
    // The lanes of one swimlane stay one width; another swimlane beside it is left alone.
    for (const [id, next] of [...grown]) {
      for (const other of lanesWith(id)) {
        const zone = grown.get(other) ?? zones.get(other)!;
        if (zone.x + zone.width < next.x + next.width) grown.set(other, { ...zone, width: next.x + next.width - zone.x });
      }
    }
    return grown;
  };
  // A shape grows for a longer label where it stands, so in a lane that is checked before anything is written.
  for (const { node, label } of labelChanges) {
    const group = canvas.groups.find(g => g.nodes.includes(node.id) && isLane(g.element));
    if (!group || node.parts || node.labelElement) continue;
    const target = byElement.get(node.element)!;
    const fontSize = Number(all.find(e => e.type === 'text' && e.containerId === target.id)?.fontSize ?? target.fontSize ?? (target as { label?: { fontSize?: number } }).label?.fontSize ?? 20);
    const text = node.kind === 'step' && node.number !== undefined ? `${node.number}. ${label}` : label;
    const wanted = target.type === 'diamond' ? wrapDecision(label, fontSize) : fittedSize({ ...target, text: undefined, fontSize, label: { text } } as ServerElement);
    const [width, height] = [Math.max(target.width ?? 0, wanted?.width ?? 0), Math.max(target.height ?? 0, wanted?.height ?? 0)];
    if (width <= (target.width ?? 0) && height <= (target.height ?? 0)) continue;
    // A diamond grows to both sides, another shape to the right.
    const x = target.type === 'diamond' ? target.x - (width - (target.width ?? 0)) / 2 : target.x;
    const lane = zones.get(group.element)!;
    if (x < lane.x || x + width > lane.x + lane.width || target.y + height > lane.y + lane.height - LANE_MARGIN) {
      throw new Error(`With the label "${label}", ${named(node)} would not fit its lane: use a shorter label, or draw the swimlane again with layout_diagram`);
    }
  }
  // A table that grows stays where it is; what is under it and would be covered moves down to make room.
  const partsOf = (t: { node: ExtractedNode; plan: TablePlan }): string[] => [t.node.element, ...Object.values(t.node.parts ?? {}), ...Object.values(t.plan.columns), ...t.plan.removed];
  const tableParts = new Set(tables.flatMap(partsOf));
  const before = tables.map(t => boxOf(byElement.get(t.node.element)!));
  for (const [index, { node, plan }] of tables.entries()) {
    const was = before[index]!;
    // A wider table grows to the left instead, its right edge kept, when only that side has the room.
    const beside = solid.filter(e => !tableParts.has(e.id) && e.y < was.y + was.height).map(boxOf);
    const others = [...beside, ...tables.filter((_, i) => i !== index && before[i]!.y < was.y + was.height).map(t => t.plan.box)];
    const crowds = (box: Box): boolean => others.some(o => crowding({ was, box }, { was: o, box: o }));
    const wider = plan.box.width - was.width;
    const leftward = { ...plan.box, x: plan.box.x - wider };
    const frameId = byElement.get(node.element)!.frameId;
    const frame = frameId ? boxOf(byElement.get(frameId)!) : undefined;
    if (wider > 0 && crowds(plan.box) && !crowds(leftward) && (!frame || leftward.x >= frame.x)) shiftTable(plan, -wider);
  }

  // What moves as one: a table, a group of shapes, or a zone that holds none of the tables that grew, with all it holds.
  interface Unit extends Changed { frameId: string | null; elements: ServerElement[]; table?: TablePlan }
  const grew = tables.filter((t, i) => t.plan.box.height > before[i]!.height);
  const inLane = (box: Box): boolean => [...zones].some(([id, zone]) => isLane(id) && centreIn(box, zone));
  const boxRound = (elements: ServerElement[]): Box => {
    const [x, y] = [Math.min(...elements.map(e => e.x)), Math.min(...elements.map(e => e.y))];
    return { x, y, width: Math.max(...elements.map(e => e.x + (e.width ?? 0))) - x, height: Math.max(...elements.map(e => e.y + (e.height ?? 0))) - y };
  };
  const units: Unit[] = tables.map(({ node, plan }, i) => ({
    was: before[i]!, box: plan.box, frameId: byElement.get(node.element)!.frameId ?? null, table: plan,
    elements: partsOf({ node, plan }).flatMap(id => byElement.get(id) ?? [])
  }));
  if (grew.length) {
    const free = solid.filter(e => !tableParts.has(e.id));
    const holdsNone = [...zones].filter(([id, zone]) => !isLane(id) && !before.some(b => centreIn(b, zone))).sort((a, b) => area(b[1]) - area(a[1]));
    const taken = new Set<string>();
    for (const [id, zone] of holdsNone) {
      if (taken.has(id)) continue;
      const frameId = byElement.get(id)!.frameId ?? null;
      const held = [...free, ...[...zones.keys()].map(z => byElement.get(z)!)]
        .filter(e => (e.frameId ?? null) === frameId && !taken.has(e.id) && (e.id === id || centreIn(boxOf(e), zone)));
      held.forEach(e => taken.add(e.id));
      units.push({ was: zone, box: zone, frameId, elements: held });
    }
    const groups = new Map<string, ServerElement[]>();
    for (const e of free.filter(e => !taken.has(e.id))) {
      const key = e.groupIds?.[0] ?? e.id;
      groups.set(key, [...(groups.get(key) ?? []), e]);
    }
    for (const elements of groups.values()) units.push({ was: boxRound(elements), box: boxRound(elements), frameId: elements[0]!.frameId ?? null, elements });
  }
  // A lane has a fixed height, so nothing in one is pushed.
  const movable = units.filter(u => !inLane(u.was));
  const pushed = new Set<string>();
  const pushedTo: Array<{ zoneIds: string[]; box: () => Box }> = [];
  const boundTo = new Map<string, ServerElement>(all.filter(e => e.type === 'text' && e.containerId).map(e => [e.containerId!, e]));
  for (const frameId of new Set(movable.map(u => u.frameId))) {
    const here = movable.filter(u => u.frameId === frameId);
    for (const [i, dy] of pushedDown(here).entries()) {
      if (!dy) continue;
      const unit = here[i]!;
      const elements = unit.elements.flatMap(e => [e, ...(boundTo.has(e.id) ? [boundTo.get(e.id)!] : [])]);
      const holding = [...zones].filter(([id, zone]) => !elements.some(e => e.id === id) && (byElement.get(id)!.frameId ?? null) === frameId && centreIn(unit.was, zone)).map(([id]) => id);
      if (unit.table) shiftTable(unit.table, 0, dy);
      // Moved in this copy of the scene too, so everything worked out from here on sees the new places.
      for (const e of elements) {
        if (pushed.has(e.id)) continue;
        e.y += dy;
        pushed.add(e.id);
        if (zones.has(e.id)) zones.set(e.id, boxOf(e));
      }
      const after = { ...unit.box, y: unit.box.y + (unit.table ? 0 : dy) };
      unit.box = unit.table ? unit.table.box : after;
      pushedTo.push({ zoneIds: holding, box: () => unit.box });
    }
  }
  if (pushed.size) summary.push('Moved what was in the way down to make room');

  const obstacles: Box[] = solid.map(boxOf);
  // A node placed on an arrow already there would hide it, so the line of each arrow is room taken too: a slanted segment as a
  // run of small boxes, not the one big box between its ends.
  for (const arrow of remaining.filter(e => e.type === 'arrow')) {
    const points = pathOf(arrow);
    points.slice(1).forEach((to, i) => {
      const from = points[i]!;
      const steps = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / (2 * ARROW_ROOM)));
      for (let k = 0; k <= steps; k++) {
        const [x, y] = [from[0] + ((to[0] - from[0]) * k) / steps, from[1] + ((to[1] - from[1]) * k) / steps];
        obstacles.push({ x: x - ARROW_ROOM, y: y - ARROW_ROOM, width: 2 * ARROW_ROOM, height: 2 * ARROW_ROOM });
      }
    });
  }
  for (const [index, { node, plan }] of tables.entries()) {
    const was = before[index]!;
    const own = new Set(partsOf(tables[index]!));
    const self = { was, box: plan.box };
    const rest = units.filter(u => u.table !== plan && !u.elements.some(e => own.has(e.id)));
    const near = grew.length ? rest : solid.filter(e => !tableParts.has(e.id)).map(e => ({ was: boxOf(e), box: boxOf(e) }));
    if (near.some(other => crowding(self, other))) warnings.push(`${named(node)} is bigger now and is up against another shape`);
    obstacles.push(plan.box);
    for (const group of canvas.groups.filter(g => g.nodes.includes(node.id))) {
      const lane = isLane(group.element) ? zones.get(group.element)! : undefined;
      if (lane && plan.box.height > was.height && plan.box.y + plan.box.height > lane.y + lane.height - LANE_MARGIN) {
        throw new Error(`With these rows ${named(node)} would not fit its lane: give it fewer, or draw the swimlane again with layout_diagram`);
      }
      for (const [id, next] of stretched(group.element, plan.box)) { zones.set(id, next); grownZones.add(id); }
    }
  }
  for (const { zoneIds, box } of pushedTo) {
    for (const zoneId of zoneIds) for (const [id, next] of stretched(zoneId, box())) { zones.set(id, next); grownZones.add(id); }
  }
  // Stretching must bring in no shape the group does not already hold.
  const shapesOn = remaining.filter(e => ['rectangle', 'diamond', 'ellipse', 'image'].includes(e.type) && !e.customData?.intent?.group);
  const takesNothingIn = (zoneId: string, box: Box): boolean => [...stretched(zoneId, box)].every(([id, next]) => {
    const frame = byElement.get(id)!.frameId ?? null;
    const others = [...shapesOn.filter(e => (e.frameId ?? null) === frame).map(boxOf), ...[...placed.values()].map(p => p.box)];
    return others.every(shape => centreIn(shape, zones.get(id)!) || !centreIn(shape, next));
  });
  const boxOfEnd = (end: End): Box | undefined => (end.fresh ? placed.get(end.id)?.box : boxOf(byElement.get(end.node!.element)!));
  // A node inside nested groups belongs to the innermost, the smallest.
  const groupOfEnd = (end: End): string | undefined => end.fresh
    ? placed.get(end.id)?.group
    : canvas.groups.filter(g => g.nodes.includes(end.id)).sort((a, b) => area(zones.get(a.element)!) - area(zones.get(b.element)!))[0]?.id;
  const pending = [...newNodes];
  while (pending.length) {
    const anchorsOf = (id: string): Array<{ anchor: Anchor; group?: string }> => newEdges.flatMap(edge => {
      const [other, after] = edge.to.id === id && edge.from.id !== id ? [edge.from, true] : edge.from.id === id && edge.to.id !== id ? [edge.to, false] : [undefined, false];
      const box = other && boxOfEnd(other);
      return box ? [{ anchor: { box, after }, group: groupOfEnd(other!) }] : [];
    });
    const node = pending.splice(Math.max(0, pending.findIndex(n => anchorsOf(n.id).length > 0)), 1)[0]!;
    const anchors = anchorsOf(node.id);
    const groups = new Set(anchors.map(a => a.group));
    const wanted = node.group === undefined ? (groups.size === 1 ? [...groups][0] : undefined) : canvas.groups.find(g => g.id === node.group || norm(g.label) === norm(node.group))?.id;
    if (node.group !== undefined && wanted === undefined) warnings.push(`There is no group "${node.group}", so "${node.label ?? node.id}" is not in one`);
    const zoneId = wanted === undefined ? undefined : canvas.groups.find(g => g.id === wanted)!.element;
    // A section of a Gantt chart is read as a group, but it is only its heading.
    if (zoneId && byElement.get(zoneId)!.type === 'text') throw new Error(GANTT_UNSUPPORTED);
    const sized = built.get(node.id)!;
    const taken = [...obstacles, ...[...placed.values()].map(p => p.box)];
    const place = (extra: { within?: Box; accept?: (box: Box) => boolean }): Box => ({
      ...placeNode(sized, { anchors: anchors.map(a => a.anchor), direction: canvas.direction, obstacles: taken, ...extra, ...(scope ? { frame: { x: scope.frame.x, y: scope.frame.y, width: scope.frame.width, height: scope.frame.height } } : {}) }),
      width: sized.width, height: sized.height
    });
    const parent = mapped.has(node.id) ? anchors.find(a => a.anchor.after)?.anchor.box : undefined;
    const middle = (b: Box): [number, number] => [b.x + b.width / 2, b.y + b.height / 2];
    const far = (a: Box, b: Box): number => Math.hypot(middle(a)[0] - middle(b)[0], middle(a)[1] - middle(b)[1]);
    const lane = zoneId && isLane(zoneId) ? zones.get(zoneId)! : undefined;
    if (lane && sized.height + 2 * LANE_MARGIN > lane.height) throw new Error(`"${node.label ?? node.id}" is taller than its lane: use a shorter label or another kind, or draw the swimlane again with layout_diagram`);
    // The right edge of the lane's name, which runs down its left side; a node goes past it.
    const pastName = (): number => {
      const group = byElement.get(zoneId!)!.customData!.intent!.group;
      const names = remaining.filter(e => e.type === 'text' && e.customData?.intent?.part === 'label' && e.customData.intent.group === group && centreIn(boxOf(e), lane!));
      return Math.max(lane!.x, ...names.map(e => e.x + (e.width ?? 0))) + GROUP_PAD;
    };
    let box = lane
      ? { ...placeInLane(sized, lane, anchors.map(a => a.anchor), taken, pastName()), width: sized.width, height: sized.height }
      : parent
      ? (() => {
        const shapes = [...solid.map(boxOf), ...[...placed.values()].map(p => p.box)];
        const far = (a: Box): number => Math.hypot(a.x + a.width / 2 - parent.x - parent.width / 2, a.y + a.height / 2 - parent.y - parent.height / 2);
        const centre = centres.map(boxOf).sort((a, b) => far(a) - far(b))[0]!;
        return { ...placeOutward(sized, centre, parent, taken, shapes, scope?.frame), width: sized.width, height: sized.height };
      })()
      : place(zoneId ? { within: zones.get(zoneId)!, accept: at => takesNothingIn(zoneId, at) } : {});
    const fits = !zoneId || takesNothingIn(zoneId, box);
    if (!fits && lane) throw new Error(`There is no room for "${node.label ?? node.id}" in its lane without running into what is beside the swimlane: draw the swimlane again with layout_diagram`);
    if (!fits) {
      warnings.push(`"${node.label ?? node.id}" is not in the group: there is no room to stretch it without taking in other shapes`);
      // It goes where it would with no group, and outside the one it was meant for.
      box = place({ accept: at => !centreIn(at, zones.get(zoneId)!) });
    }
    placed.set(node.id, { box, sized, ...(wanted === undefined || !fits ? {} : { group: wanted }) });
    if (zoneId && fits) {
      for (const [id, next] of stretched(zoneId, box)) {
        zones.set(id, next);
        grownZones.add(id);
      }
    }
  }

  if (dryRun) return { success: true, dryRun: true, summary, ...(warnings.length ? { warnings } : {}) };

  // Writes: what is removed is saved first, then removed, changed and added.
  const snapshot = gone.size ? `before-update-${Date.now()}` : undefined;
  if (snapshot) await saveSnapshot(snapshot);
  if (gone.size) await deleteElements([...gone]);

  const boundText = new Map(all.filter(e => e.type === 'text' && e.containerId).map(e => [e.containerId!, e]));
  const retext = async (target: ServerElement, text: string): Promise<void> => {
    const bound = boundText.get(target.id);
    await updateElementStrict(bound ? { id: bound.id, text, originalText: text } as never : prepareElementUpdate(target.id, { text }, target.type) as never);
  };
  const fit: string[] = [];
  const resizedDecisions: ServerElement[] = [];
  // A decision is wrapped and sized as layout_diagram does it, in one update: left to the text alone, the diamond would only grow taller.
  const redrawDecision = async (target: ServerElement, label: string): Promise<void> => {
    const bound = boundText.get(target.id);
    // A shape with no font size of its own is drawn at the editor's 20.
    const drawnAt = bound?.fontSize ?? target.fontSize ?? (target as { label?: { fontSize?: number } }).label?.fontSize ?? 20;
    const { text, width, height } = wrapDecision(label, Number(drawnAt));
    const { label: _was, ...intent } = (target.customData?.intent ?? {}) as Record<string, string>;
    const size = { width: Math.max(target.width ?? 0, width), height: Math.max(target.height ?? 0, height) };
    // It grows to both sides, so the arrows above and below stay straight; on a frame, not past the frame's left edge.
    const frame = target.frameId ? byElement.get(target.frameId) : undefined;
    const x = Math.max(target.x - (size.width - (target.width ?? 0)) / 2, Math.min(target.x, frame?.x ?? -Infinity));
    const customData = { ...target.customData, intent: { ...intent, ...(text === label ? {} : { label }) } };
    await updateElementStrict({ id: target.id, x, ...size, customData, ...(bound ? {} : { label: { ...target.label, text } }) } as never);
    // The server leaves a shape's own text element where it was, so it goes along by hand.
    if (bound) await updateElementStrict({ id: bound.id, x: bound.x + x - target.x + (size.width - (target.width ?? 0)) / 2, y: bound.y + (size.height - (target.height ?? 0)) / 2, text, originalText: text } as never);
    if (size.width !== target.width || size.height !== target.height) {
      const [before, after] = [boxOf(target), { x, y: target.y, ...size }];
      if (solid.some(o => o.id !== target.id && meets(after, boxOf(o)) && !meets(before, boxOf(o)))) warnings.push(`"${label}" is bigger now and is up against another shape`);
      resizedDecisions.push({ ...target, x, ...size });
    }
    // Later changes in this request write customData from this copy.
    target.customData = customData;
  };
  // A table's own shapes are written with its rows; the server leaves a shape's text element behind, so those are here too.
  const rewritten = new Set(tables.flatMap(t => t.plan.moved.flatMap(m => [m.id, ...(boundText.has(m.id) ? [boundText.get(m.id)!.id] : [])])));
  for (const id of pushed) {
    const element = all.find(e => e.id === id)!;
    if (!rewritten.has(id) && !gone.has(id)) await updateElementStrict({ id, x: element.x, y: element.y } as never);
  }
  for (const { node, label } of labelChanges) {
    if (node.labelElement) { await updateElementStrict({ id: node.labelElement, text: label, originalText: label } as never); continue; }
    const target = byElement.get(node.parts ? node.parts.header ?? node.element : node.element)!;
    if (target.type === 'diamond') { await redrawDecision(target, label); continue; }
    await retext(target, node.kind === 'step' && node.number !== undefined ? `${node.number}. ${label}` : label);
    if (!node.parts) fit.push(target.id);
  }
  for (const { node, color } of colourChanges) {
    const { stroke, fill } = PALETTE[color];
    // The box of a cylinder or a cloud is not drawn: its colour is in the pieces grouped with it.
    if (isShapeKind(node.kind)) {
      for (const id of node.contents ?? []) await updateElementStrict({ id, strokeColor: stroke, backgroundColor: fill } as never);
      const text = boundText.get(node.element);
      await updateElementStrict((text ? { id: text.id, strokeColor: stroke } : { id: node.element, label: { ...byElement.get(node.element)?.label, text: labelChanges.find(c => c.node === node)?.label ?? byElement.get(node.element)?.label?.text, strokeColor: stroke } }) as never);
    } else if (node.parts?.header) {
      await updateElementStrict({ id: node.parts.header, strokeColor: stroke, backgroundColor: fill } as never);
      await updateElementStrict({ id: node.element, strokeColor: stroke } as never);
    } else await updateElementStrict({ id: node.element, strokeColor: stroke, backgroundColor: fill } as never);
  }
  for (const { node, link } of linkChanges) await updateElementStrict({ id: node.element, link } as never);
  for (const { edge, label, style } of edgeChanges) {
    if (label) await retext(byElement.get(edge.element)!, label);
    if (style) await updateElementStrict({ id: edge.element, strokeStyle: style } as never);
  }
  for (const { plan } of tables) {
    for (const { id, box, text } of plan.moved) {
      const element = byElement.get(id)!;
      const bound = boundText.get(id);
      // The server leaves a shape's own text element where it was, so it goes along by hand.
      if (bound) await updateElementStrict({ id: bound.id, x: bound.x + box.x - element.x, y: bound.y + box.y - element.y, ...(text === undefined ? {} : { text, originalText: text }) } as never);
      await updateElementStrict({ id, ...box, ...(!bound && text !== undefined ? { label: { ...element.label, text } } : {}) } as never);
    }
  }
  for (const { element, evidence } of evidenceChanges) await updateElementStrict({ id: element, customData: { ...byElement.get(element)!.customData, evidence } } as never);
  if (fit.length) await fitToText(fit);

  // The new nodes and their arrows are created in one request.
  // A frame clips what it holds, so an arrow that leaves it is left out of every frame.
  const elements = [
    ...tables.flatMap(t => t.plan.created),
    ...[...placed].flatMap(([id, p]) => {
      const shapes = p.sized.build(p.box.x, p.box.y);
      const shape = shapes.find(e => e.id === id)!;
      if (newLinks.has(id)) shape.link = newLinks.get(id);
      const evidence = newNodes.find(n => n.id === id)!.evidence;
      if (evidence) shape.customData = { ...(shape.customData as object), evidence };
      return shapes;
    }).map(e => (scope ? { ...e, frameId: scope.frame.id } : e)),
    ...newEdges.map(edge => {
      const heads = edgeHeads(edge);
      const branch = centres.length > 0 && [edge.from, edge.to].every(end => (end.fresh ? mapped.has(end.id) : isMapShape(end.node!.element)));
      return {
        type: 'arrow', x: 0, y: 0, startElementId: edge.fromShape, endElementId: edge.toShape, elbowed: !branch, ...heads,
        ...(colors.has(edge.to.id) ? { strokeColor: PALETTE[colors.get(edge.to.id)!].stroke } : {}),
        ...(edge.evidence ? { customData: { ...(heads.customData as object), evidence: edge.evidence } } : {}),
        ...(edge.label ? { text: edge.label, fontSize: 14 } : {}),
        ...(edge.style && (edge.style !== 'solid' || edge.relation) ? { strokeStyle: edge.style } : {}),
        ...(scope && !edge.across ? { frameId: scope.frame.id } : {})
      };
    })
  ].map(e => prepareElement(e));
  const created = elements.length ? await batchCreateElementsStrict(elements as ServerElement[]) : [];
  const arrows = created.filter(e => e.type === 'arrow' && (e as { elbowed?: boolean }).elbowed).map(e => e.id);
  // An arrow followed each row while the others were still in their old places, so the elbow ones are routed once all is written.
  const resized = new Set([...tables.flatMap(t => t.plan.moved.map(m => m.id)), ...pushed]);
  const elbows = all.filter(e => e.type === 'arrow' && (e as { elbowed?: boolean }).elbowed && !(e as { fixedSegments?: unknown[] }).fixedSegments?.length && !gone.has(e.id) && arrowEnds(e).every(Boolean) && arrowEnds(e).some(end => resized.has(end!))).map(e => e.id);
  if (arrows.length || elbows.length) await routeArrowsStrict([...arrows, ...elbows]);
  for (const id of grownZones) {
    const zone = byElement.get(id)!;
    const next = zones.get(id)!;
    await updateElementStrict({ id, ...next } as never);
    // A second drawing on the canvas repeats the group ids, so the title is also the one this zone held.
    const isTitle = (e: ServerElement): boolean => e.type === 'text' && e.customData?.intent?.part === 'label' && e.customData.intent.group === zone.customData!.intent!.group
      && (e.frameId ?? null) === (zone.frameId ?? null) && centreIn(boxOf(e), boxOf(zone));
    for (const title of remaining.filter(isTitle)) {
      await updateElementStrict({ id: title.id, x: title.x + next.x - zone.x, y: title.y + next.y - zone.y } as never);
    }
  }
  const inFrame = new Map<string, ServerElement[]>();
  const holds = (frameId: string, element: ServerElement): void => { inFrame.set(frameId, [...(inFrame.get(frameId) ?? []), element]); };
  if (scope) created.filter(e => e.frameId === scope.frame.id).forEach(e => holds(scope.frame.id, e));
  for (const { node, plan } of tables) {
    const card = byElement.get(node.element)!;
    if (card.frameId) holds(card.frameId, { ...card, ...plan.box });
  }
  for (const element of all) if (pushed.has(element.id) && element.frameId) holds(element.frameId, element);
  for (const diamond of resizedDecisions) if (diamond.frameId) holds(diamond.frameId, diamond);
  let frameGrew;
  for (const [frameId, held] of inFrame) frameGrew = await growFrame(scope?.frame.id === frameId ? scope : await frameScope(frameId), held) ?? frameGrew;

  const touched = new Set([...created.map(e => e.id), ...[...labelChanges, ...colourChanges, ...tables].map(c => c.node.element)]);
  await selectElements([...touched]);

  return {
    success: true, summary,
    ...(snapshot ? { snapshot, undo: `restore_snapshot with name "${snapshot}" brings back what was removed (it also undoes anything done since)` } : {}),
    ...(warnings.length ? { warnings } : {}),
    ...(frameGrew ? { frameGrew } : {})
  };
}
