import { z } from 'zod';
import type { ServerElement } from '../types.js';
import {
  batchCreateElementsStrict, getElements, routeArrowsStrict, saveSnapshot, selectElements, updateElementStrict
} from './canvas-client.js';
import { deleteElements, fitToText } from './bulk-ops.js';
import { DiagramArgs } from './diagram-ops.js';
import { CardinalitySchema, COLUMN_REFS } from './diagram-ops.js';
import { EvidenceSchema, type Evidence } from './evidence.js';
import { buildNode, edgeHeads, PALETTE, rowId } from './diagram-layout.js';
import { linkTargets, linkTo, norm, resolveLink } from './links.js';
import { planRows, shiftTable, type TablePlan } from './diagram-table.js';
import { isShapeKind } from './shapes.js';
import type { ColorName, Sized } from './diagram-layout.js';
import { extractDiagram } from './diagram-extract.js';
import type { ExtractedDiagram, ExtractedEdge, ExtractedNode } from './diagram-extract.js';
import { centreIn, clear, findNode, GROUP_PAD, inside, mentions, placeNode, SEQUENCE_UNSUPPORTED } from './diagram-update.js';
import type { Anchor, Box } from './diagram-update.js';
import { frameScope, growFrame } from './frame-ops.js';
import { arrowEnds, pathOf } from './layout-check.js';
import { prepareElement, prepareElementUpdate } from './normalize.js';

const ARROW_ROOM = 12;
const REF = z.string().min(1).max(80);
const STYLE = z.enum(['solid', 'dashed', 'dotted']);
// A new node is described as layout_diagram describes one, plus the group it belongs to.
const NewNode = DiagramArgs.shape.nodes.element.extend({ group: z.string().max(80).optional() });

const UpdateArgs = z.object({
  add: z.object({
    nodes: z.array(NewNode).max(30).optional(),
    edges: z.array(z.object({ from: REF, to: REF, label: z.string().max(60).optional(), style: STYLE.optional(), cardinality: CardinalitySchema.optional(), ...COLUMN_REFS, evidence: EvidenceSchema.optional() })).max(60).optional()
  }).optional(),
  change: z.object({
    nodes: z.array(z.object({ node: REF, label: z.string().min(1).max(200).optional(), color: z.enum(Object.keys(PALETTE) as [ColorName, ...ColorName[]]).optional(), rows: DiagramArgs.shape.nodes.element.shape.rows, link: z.string().max(80).optional(), evidence: EvidenceSchema.optional() })).max(60).optional(),
    edges: z.array(z.object({ from: REF, to: REF, current: z.string().max(60).optional(), label: z.string().min(1).max(60).optional(), style: STYLE.optional(), evidence: EvidenceSchema.optional() })).max(60).optional()
  }).optional(),
  remove: z.object({
    nodes: z.array(REF).max(60).optional(),
    edges: z.array(z.object({ from: REF, to: REF, current: z.string().max(60).optional() })).max(60).optional()
  }).optional(),
  dryRun: z.boolean().optional(),
  frame: z.string().optional()
}).refine(args => [args.add?.nodes, args.add?.edges, args.change?.nodes, args.change?.edges, args.remove?.nodes, args.remove?.edges].some(list => list?.length), 'Nothing to do: give add, change or remove');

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
 * arrows removed. Nothing that is already there moves; a new node goes beside the one it connects to.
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
  for (const node of newNodes) {
    if (built.has(node.id)) throw new Error(`The id "${node.id}" is given to two new nodes`);
    const exists = canvas.nodes.find(n => n.id === node.id)?.label ?? (takenIds.has(node.id) ? node.id : undefined);
    if (exists !== undefined) throw new Error(`The id "${node.id}" is already used on the canvas ("${exists}"): use change to rename it, or pick another id`);
    const { group: _group, ...spec } = node;
    const sized = buildNode(spec, takenIds);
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
  const obstacles: Box[] = remaining
    .filter(e => ['rectangle', 'diamond', 'ellipse', 'text', 'image'].includes(e.type) && !e.containerId && !e.customData?.intent?.group)
    .map(boxOf);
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
  const placed = new Map<string, Placed>();
  const grownZones = new Set<string>();
  const around = (zone: Box, inner: Box): Box => {
    const [x0, y0] = [Math.min(zone.x, inner.x - GROUP_PAD), Math.min(zone.y, inner.y - GROUP_PAD)];
    return { x: x0, y: y0, width: Math.max(zone.x + zone.width, inner.x + inner.width + GROUP_PAD) - x0, height: Math.max(zone.y + zone.height, inner.y + inner.height + GROUP_PAD) - y0 };
  };
  // The groups that change to hold `box`: the group itself and every group around it, each at its new size.
  const stretched = (zoneId: string, box: Box): Map<string, Box> => {
    const grown = new Map<string, Box>();
    const hold = (id: string, inner: Box): void => {
      const zone = grown.get(id) ?? zones.get(id)!;
      const next = around(zone, inner);
      if (next.x === zone.x && next.y === zone.y && next.width === zone.width && next.height === zone.height) return;
      grown.set(id, next);
      for (const [other, outer] of zones) if (other !== id && inside(zones.get(id)!, outer)) hold(other, next);
    };
    hold(zoneId, box);
    return grown;
  };
  // A table that grows is not moved, and nothing else is: its groups stretch to hold it where they can.
  for (const { node, plan } of tables) {
    const before = boxOf(byElement.get(node.element)!);
    // The other shapes as they will be: a table already placed by this request counts at its new size.
    const done = tables.slice(0, tables.findIndex(t => t.node.id === node.id));
    const own = new Set([node.element, ...Object.values(node.parts ?? {}), ...Object.values(plan.columns), ...plan.removed,
      ...done.flatMap(t => [t.node.element, ...Object.values(t.node.parts ?? {}), ...Object.values(t.plan.columns)])]);
    const others = [...remaining.filter(e => !own.has(e.id) && ['rectangle', 'diamond', 'ellipse', 'text', 'image'].includes(e.type) && !e.containerId && !e.customData?.intent?.group).map(boxOf), ...done.map(t => t.plan.box)];
    // Too close is when no arrow could run between them; covering counts even for a shape that was close already.
    const meets = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
    const crowds = (box: Box): boolean => others.some(o => (!clear(box, [o]) && clear(before, [o])) || (meets(box, o) && !meets(before, o)));
    // A wider table grows to the left instead, its right edge kept, when only that side has the room.
    const wider = plan.box.width - before.width;
    const leftward = { ...plan.box, x: plan.box.x - wider };
    const frame = plan.frame ? boxOf(byElement.get(plan.frame)!) : undefined;
    if (wider > 0 && crowds(plan.box) && !crowds(leftward) && (!frame || leftward.x >= frame.x)) shiftTable(plan, -wider);
    if (crowds(plan.box)) warnings.push(`${named(node)} is bigger now and is up against another shape`);
    obstacles.push(plan.box);
    for (const group of canvas.groups.filter(g => g.nodes.includes(node.id))) {
      for (const [id, next] of stretched(group.element, plan.box)) { zones.set(id, next); grownZones.add(id); }
    }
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
    const sized = built.get(node.id)!;
    const taken = [...obstacles, ...[...placed.values()].map(p => p.box)];
    const place = (extra: { within?: Box; accept?: (box: Box) => boolean }): Box => ({
      ...placeNode(sized, { anchors: anchors.map(a => a.anchor), direction: canvas.direction, obstacles: taken, ...extra, ...(scope ? { frame: { x: scope.frame.x, y: scope.frame.y, width: scope.frame.width, height: scope.frame.height } } : {}) }),
      width: sized.width, height: sized.height
    });
    let box = place(zoneId ? { within: zones.get(zoneId)!, accept: at => takesNothingIn(zoneId, at) } : {});
    const fits = !zoneId || takesNothingIn(zoneId, box);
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
  for (const { node, label } of labelChanges) {
    if (node.labelElement) { await updateElementStrict({ id: node.labelElement, text: label, originalText: label } as never); continue; }
    const target = byElement.get(node.parts ? node.parts.header ?? node.element : node.element)!;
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
      if (bound) await updateElementStrict({ id: bound.id, y: bound.y + box.y - element.y, ...(text === undefined ? {} : { text, originalText: text }) } as never);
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
      return {
        type: 'arrow', x: 0, y: 0, startElementId: edge.fromShape, endElementId: edge.toShape, elbowed: true, ...heads,
        ...(edge.evidence ? { customData: { ...(heads.customData as object), evidence: edge.evidence } } : {}),
        ...(edge.label ? { text: edge.label, fontSize: 14 } : {}),
        ...(edge.style && edge.style !== 'solid' ? { strokeStyle: edge.style } : {}),
        ...(scope && !edge.across ? { frameId: scope.frame.id } : {})
      };
    })
  ].map(e => prepareElement(e));
  const created = elements.length ? await batchCreateElementsStrict(elements as ServerElement[]) : [];
  const arrows = created.filter(e => e.type === 'arrow').map(e => e.id);
  // An arrow a browser saved carries only bindings, which moving a row does not follow. An elbow arrow is routed again; of a
  // straight or curved one only the joined ends move, with their shapes, so its bends and a free end stay where they are.
  const resized = new Map(tables.flatMap(t => t.plan.moved.map(m => [m.id, m.box] as const)));
  const followers = all.filter(e => e.type === 'arrow' && !gone.has(e.id) && arrowEnds(e).some(end => end && resized.has(end)));
  const elbows = followers.filter(e => (e as { elbowed?: boolean }).elbowed).map(e => e.id);
  for (const arrow of followers) {
    const { start, end, points } = arrow as ServerElement & { start?: unknown; end?: unknown; points?: number[][] };
    if (elbows.includes(arrow.id) || start || end || !points?.length) continue;
    const at: Array<[number, number]> = (points as Array<[number, number]>).map(([x, y]) => [arrow.x + x, arrow.y + y]);
    let moved = false;
    arrowEnds(arrow).forEach((id, i) => {
      const box = id ? resized.get(id) : undefined;
      if (!box) return;
      const was = boxOf(byElement.get(id!)!);
      const point = at[i === 0 ? 0 : at.length - 1]!;
      // Each coordinate goes with the side of the shape it is nearer to.
      const dx = point[0] > was.x + was.width / 2 ? box.x + box.width - was.x - was.width : box.x - was.x;
      const dy = point[1] > was.y + was.height / 2 ? box.y + box.height - was.y - was.height : box.y - was.y;
      // A table that lost many rows can leave the edge the end went by: an end on the side stays on it.
      const onSide = point[1] >= was.y && point[1] <= was.y + was.height;
      const ny = onSide ? Math.min(Math.max(point[1] + dy, box.y), box.y + box.height) : point[1] + dy;
      if (dx || ny !== point[1]) moved = true;
      point[0] += dx;
      point[1] = ny;
    });
    if (!moved) continue;
    const [x, y] = at[0]!;
    const next: Array<[number, number]> = at.map(p => [p[0] - x, p[1] - y]);
    const span = (axis: 0 | 1): number => Math.max(...next.map(p => p[axis])) - Math.min(...next.map(p => p[axis]));
    await updateElementStrict({ id: arrow.id, x, y, points: next, width: span(0), height: span(1) } as never);
  }
  if (arrows.length || elbows.length) await routeArrowsStrict([...arrows, ...elbows]);
  for (const id of grownZones) await updateElementStrict({ id, ...zones.get(id)! } as never);
  let frameGrew = scope && created.length ? await growFrame(scope, created.filter(e => e.frameId === scope.frame.id)) : undefined;
  for (const { node, plan } of tables) {
    const card = byElement.get(node.element)!;
    if (card.frameId) frameGrew = await growFrame(await frameScope(card.frameId), [{ ...card, ...plan.box }]) ?? frameGrew;
  }

  const touched = new Set([...created.map(e => e.id), ...[...labelChanges, ...colourChanges].map(c => c.node.element)]);
  await selectElements([...touched]);

  return {
    success: true, summary,
    ...(snapshot ? { snapshot, undo: `restore_snapshot with name "${snapshot}" brings back what was removed (it also undoes anything done since)` } : {}),
    ...(warnings.length ? { warnings } : {}),
    ...(frameGrew ? { frameGrew } : {})
  };
}
