import { z } from 'zod';
import type { ServerElement } from '../types.js';
import {
  batchCreateElementsStrict, getElements, routeArrowsStrict, saveSnapshot, selectElements, updateElementStrict
} from './canvas-client.js';
import { deleteElements, fitToText } from './bulk-ops.js';
import { DiagramArgs } from './diagram-ops.js';
import { buildNode, PALETTE } from './diagram-layout.js';
import type { ColorName } from './diagram-layout.js';
import { extractDiagram } from './diagram-extract.js';
import type { ExtractedDiagram, ExtractedEdge, ExtractedNode } from './diagram-extract.js';
import { findNode, placeNode } from './diagram-update.js';
import type { Anchor, Box } from './diagram-update.js';
import { frameScope, growFrame } from './frame-ops.js';
import { arrowEnds } from './layout-check.js';
import { prepareElement, prepareElementUpdate } from './normalize.js';

const REF = z.string().min(1).max(80);
const STYLE = z.enum(['solid', 'dashed', 'dotted']);
// A new node is described as layout_diagram describes one, plus the group it belongs to.
const NewNode = DiagramArgs.shape.nodes.element.extend({ group: z.string().max(80).optional() });

const UpdateArgs = z.object({
  add: z.object({
    nodes: z.array(NewNode).max(30).optional(),
    edges: z.array(z.object({ from: REF, to: REF, label: z.string().max(60).optional(), style: STYLE.optional() })).max(60).optional()
  }).optional(),
  change: z.object({
    nodes: z.array(z.object({ node: REF, label: z.string().min(1).max(200).optional(), color: z.enum(Object.keys(PALETTE) as [ColorName, ...ColorName[]]).optional() })).max(60).optional(),
    edges: z.array(z.object({ from: REF, to: REF, current: z.string().max(60).optional(), label: z.string().min(1).max(60).optional(), style: STYLE.optional() })).max(60).optional()
  }).optional(),
  remove: z.object({
    nodes: z.array(REF).max(60).optional(),
    edges: z.array(z.object({ from: REF, to: REF, current: z.string().max(60).optional() })).max(60).optional()
  }).optional(),
  dryRun: z.boolean().optional(),
  frame: z.string().optional()
}).refine(args => [args.add?.nodes, args.add?.edges, args.change?.nodes, args.change?.edges, args.remove?.nodes, args.remove?.edges].some(list => list?.length), 'Nothing to do: give add, change or remove');

const same = (a: string | undefined, b: string | undefined): boolean => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();
const boxOf = (e: ServerElement): Box => ({ x: e.x, y: e.y, width: e.width ?? 0, height: e.height ?? 0 });
const GROUP_PAD = 24;

// One arrow from a to b: with several, `current` (its label) says which.
function findEdge(canvas: ExtractedDiagram, from: ExtractedNode, to: ExtractedNode, current: string | undefined): ExtractedEdge {
  const named = (node: ExtractedNode): string => `"${node.label || node.id}"`;
  const between = canvas.edges.filter(edge => edge.from === from.id && edge.to === to.id);
  if (!between.length) {
    const back = canvas.edges.some(edge => edge.from === to.id && edge.to === from.id);
    throw new Error(`There is no arrow from ${named(from)} to ${named(to)}${back ? ` (there is one the other way, from ${named(to)} to ${named(from)})` : ''}`);
  }
  const picked = current === undefined ? between : between.filter(edge => same(edge.label, current));
  if (picked.length === 1) return picked[0]!;
  throw new Error(picked.length
    ? `There are ${picked.length} arrows from ${named(from)} to ${named(to)} (labels: ${picked.map(edge => `"${edge.label ?? ''}"`).join(', ')}): say which with "current"`
    : `No arrow from ${named(from)} to ${named(to)} is labelled "${current}"`);
}

/**
 * Changes the diagram on the canvas by what is asked: nodes and arrows added, a label or colour or line changed, nodes and
 * arrows removed. Nothing that is already there moves; a new node goes beside the one it connects to.
 */
export async function updateDiagram(args: unknown) {
  const { add, change, remove, dryRun, frame: frameRef } = UpdateArgs.parse(args);
  const scope = frameRef === undefined ? undefined : await frameScope(frameRef);
  const all = await getElements();
  const byElement = new Map(all.map(e => [e.id, e]));
  const canvas = extractDiagram(scope ? all.filter(e => e.id === scope.frame.id || e.frameId === scope.frame.id) : all);
  const summary: string[] = [];
  const warnings: string[] = [];
  const named = (node: ExtractedNode): string => `"${node.label || node.id}"`;

  // Everything is worked out before anything is written, so a mistake in the request changes nothing.
  const removedNodes = new Map<string, ExtractedNode>();
  for (const ref of remove?.nodes ?? []) { const node = findNode(canvas, ref); removedNodes.set(node.id, node); }
  const removedArrows = new Set<string>();
  for (const node of removedNodes.values()) {
    const owned = new Set([node.element, ...(node.parts ?? [])]);
    const attached = all.filter(e => e.type === 'arrow' && arrowEnds(e).some(end => end && owned.has(end))).map(e => e.id);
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
  for (const edit of change?.nodes ?? []) {
    const node = live(edit.node);
    if (edit.label !== undefined && edit.label !== node.label) { labelChanges.push({ node, label: edit.label }); summary.push(`Renamed ${named(node)} to "${edit.label}"`); }
    if (edit.color) { colourChanges.push({ node, color: edit.color }); summary.push(`Made ${named(node)} ${edit.color}`); }
  }
  const edgeChanges: Array<{ edge: ExtractedEdge; label?: string; style?: 'solid' | 'dashed' | 'dotted' }> = [];
  for (const edit of change?.edges ?? []) {
    const [from, to] = [live(edit.from), live(edit.to)];
    const edge = findEdge(canvas, from, to, edit.current);
    edgeChanges.push({ edge, label: edit.label, style: edit.style });
    summary.push(`Changed the arrow ${named(from)} → ${named(to)}${edit.label ? ` to say "${edit.label}"` : ''}${edit.style ? ` (${edit.style})` : ''}`);
  }

  const newNodes = add?.nodes ?? [];
  const takenIds = new Set(all.map(e => e.id));
  for (const node of newNodes) {
    const exists = canvas.nodes.find(n => n.id === node.id) ?? (takenIds.has(node.id) ? { label: node.id } : undefined);
    if (exists) throw new Error(`The id "${node.id}" is already used on the canvas ("${exists.label}"): use change to rename it, or pick another id`);
    summary.push(`Added "${node.label ?? node.id}"${node.kind && node.kind !== 'box' ? ` (${node.kind})` : ''}`);
  }
  const newIds = new Set(newNodes.map(n => n.id));
  const endOf = (ref: string): { id: string; fresh: boolean; node?: ExtractedNode } =>
    newIds.has(ref) ? { id: ref, fresh: true } : { id: live(ref).id, fresh: false, node: live(ref) };
  const newEdges = (add?.edges ?? []).flatMap(edge => {
    const [from, to] = [endOf(edge.from), endOf(edge.to)];
    const label = (end: typeof from): string => end.node ? named(end.node) : `"${newNodes.find(n => n.id === end.id)?.label ?? end.id}"`;
    if (!from.fresh && !to.fresh && canvas.edges.some(e => e.from === from.id && e.to === to.id && same(e.label, edge.label))) {
      warnings.push(`The arrow ${label(from)} → ${label(to)} is already there, so it was not added`);
      return [];
    }
    summary.push(`Connected ${label(from)} → ${label(to)}${edge.label ? ` ("${edge.label}")` : ''}`);
    return [{ ...edge, from, to }];
  });

  if (dryRun) return { success: true, dryRun: true, summary, ...(warnings.length ? { warnings } : {}) };

  // Writes: what is removed is saved first, then removed, changed and added.
  const snapshot = removedNodes.size || removedArrows.size ? `before-update-${Date.now()}` : undefined;
  if (snapshot) await saveSnapshot(snapshot);
  const gone = new Set([...removedArrows, ...[...removedNodes.values()].flatMap(node => [node.element, ...(node.parts ?? [])])]);
  if (gone.size) await deleteElements([...gone]);

  const boundText = new Map(all.filter(e => e.type === 'text' && e.containerId).map(e => [e.containerId!, e]));
  const retext = async (target: ServerElement, text: string): Promise<void> => {
    const bound = boundText.get(target.id);
    await updateElementStrict(bound ? { id: bound.id, text, originalText: text } as never : prepareElementUpdate(target.id, { text }, target.type) as never);
  };
  const fit: string[] = [];
  for (const { node, label } of labelChanges) {
    const target = byElement.get(node.parts?.[0] ?? node.element)!;
    await retext(target, node.kind === 'step' && node.number !== undefined ? `${node.number}. ${label}` : label);
    if (!node.parts) fit.push(target.id);
  }
  for (const { node, color } of colourChanges) {
    const { stroke, fill } = PALETTE[color];
    if (node.parts) {
      await updateElementStrict({ id: node.parts[0]!, strokeColor: stroke, backgroundColor: fill } as never);
      await updateElementStrict({ id: node.element, strokeColor: stroke } as never);
    } else await updateElementStrict({ id: node.element, strokeColor: stroke, backgroundColor: fill } as never);
  }
  for (const { edge, label, style } of edgeChanges) {
    const arrow = byElement.get(edge.element)!;
    if (label) await retext(arrow, label);
    if (style) await updateElementStrict({ id: edge.element, strokeStyle: style } as never);
  }
  if (fit.length) await fitToText(fit);

  const created: ServerElement[] = [];
  const touched = new Set<string>();
  if (newNodes.length || newEdges.length) {
    const current = (await getElements()).filter(e => !gone.has(e.id));
    const obstacles: Box[] = current
      .filter(e => ['rectangle', 'diamond', 'ellipse', 'text', 'image'].includes(e.type) && !e.containerId && !e.customData?.intent?.group)
      .map(boxOf);
    const placed = new Map<string, { id: string; box: Box; group?: string }>();
    const boxOfEnd = (end: { id: string; fresh: boolean; node?: ExtractedNode }): Box | undefined =>
      end.fresh ? placed.get(end.id)?.box : boxOf(byElement.get(end.node!.element)!);
    const groupOfEnd = (end: { id: string; fresh: boolean; node?: ExtractedNode }): string | undefined =>
      end.fresh ? placed.get(end.id)?.group : canvas.groups.find(g => g.nodes.includes(end.id))?.id;

    const pending = [...newNodes];
    while (pending.length) {
      const anchorsOf = (id: string): Array<{ anchor: Anchor; group?: string }> => newEdges.flatMap(edge => {
        const [other, after] = edge.to.id === id && edge.from.id !== id ? [edge.from, true] : edge.from.id === id && edge.to.id !== id ? [edge.to, false] : [undefined, false];
        const box = other && boxOfEnd(other);
        return box ? [{ anchor: { box, after }, group: groupOfEnd(other!) }] : [];
      });
      const at = Math.max(0, pending.findIndex(n => anchorsOf(n.id).length > 0));
      const node = pending.splice(at, 1)[0]!;
      const anchors = anchorsOf(node.id);
      const groups = new Set(anchors.map(a => a.group));
      const wanted = node.group === undefined ? (groups.size === 1 ? [...groups][0] : undefined) : canvas.groups.find(g => g.id === node.group || same(g.label, node.group))?.id;
      if (node.group !== undefined && wanted === undefined) warnings.push(`There is no group "${node.group}", so "${node.label ?? node.id}" is not in one`);
      const zone = wanted === undefined ? undefined : byElement.get(canvas.groups.find(g => g.id === wanted)!.element);
      const { group: _group, ...spec } = node;
      const sized = buildNode(spec, takenIds);
      const position = placeNode(sized, { anchors: anchors.map(a => a.anchor), direction: canvas.direction, obstacles: [...obstacles, ...[...placed.values()].map(p => p.box)], ...(zone ? { within: boxOf(zone) } : {}) });
      const box = { ...position, width: sized.width, height: sized.height };
      placed.set(node.id, { id: node.id, box, ...(wanted === undefined ? {} : { group: wanted }) });
      const elements = sized.build(position.x, position.y).map(e => prepareElement(scope ? { ...e, frameId: scope.frame.id } : e));
      created.push(...await batchCreateElementsStrict(elements as ServerElement[]));
      if (zone) {
        const [x0, y0] = [Math.min(zone.x, box.x - GROUP_PAD), Math.min(zone.y, box.y - GROUP_PAD)];
        const [x1, y1] = [Math.max(zone.x + (zone.width ?? 0), box.x + box.width + GROUP_PAD), Math.max(zone.y + (zone.height ?? 0), box.y + box.height + GROUP_PAD)];
        if (x0 < zone.x || y0 < zone.y || x1 > zone.x + (zone.width ?? 0) || y1 > zone.y + (zone.height ?? 0)) {
          const grown = await updateElementStrict({ id: zone.id, x: x0, y: y0, width: x1 - x0, height: y1 - y0 } as never);
          byElement.set(zone.id, grown);
        }
      }
    }

    const shapeOf = (end: { id: string; fresh: boolean; node?: ExtractedNode }): string => (end.fresh ? end.id : end.node!.element);
    const arrows = newEdges.map(edge => ({
      type: 'arrow', x: 0, y: 0, startElementId: shapeOf(edge.from), endElementId: shapeOf(edge.to), elbowed: true, endArrowhead: 'arrow',
      ...(edge.label ? { text: edge.label, fontSize: 14 } : {}),
      ...(edge.style && edge.style !== 'solid' ? { strokeStyle: edge.style } : {}),
      ...(scope ? { frameId: scope.frame.id } : {})
    }));
    const made = await batchCreateElementsStrict(arrows.map(a => prepareElement(a)) as ServerElement[]);
    created.push(...made);
    if (made.length) await routeArrowsStrict(made.map(e => e.id));
  }
  const frameGrew = scope && created.length ? await growFrame(scope, created) : undefined;

  created.forEach(e => touched.add(e.id));
  for (const { node } of [...labelChanges, ...colourChanges]) touched.add(node.element);
  await selectElements([...touched].filter(id => !gone.has(id)));

  return {
    success: true, summary,
    ...(snapshot ? { snapshot, undo: `restore_snapshot with name "${snapshot}" brings back what was removed (it also undoes anything done since)` } : {}),
    ...(warnings.length ? { warnings } : {}),
    ...(frameGrew ? { frameGrew } : {})
  };
}
