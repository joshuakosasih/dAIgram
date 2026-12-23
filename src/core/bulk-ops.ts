import type { ServerElement } from '../types.js';
import { generateId } from '../types.js';
import {
  batchCreateElementsStrict, deleteElementStrict, getElements, orderElementsStrict, updateElementStrict
} from './canvas-client.js';
import { compactElement } from './compact.js';
import { addFrame, frameScope, growFrame } from './frame-ops.js';
import type { FrameGrowth } from './frame-ops.js';
import { listFrames, overlappingFrames } from './frames.js';
import { arrowEnds, fittedSize } from './layout-check.js';

/** What the canvas holds after a write, read back from the server: a write that reports success but changed nothing shows here. */
export async function sceneSummary(): Promise<{ elements: number }> {
  return { elements: (await getElements()).filter(e => !e.isDeleted).length };
}

const FRAME_TYPES = new Set(['frame', 'magicframe']);

// What a caller means by a set of ids: those, the text labels bound to them, and, unless `groups` is off, the rest of
// any group they belong to.
export function withCompanions(all: readonly ServerElement[], ids: readonly string[], groups = true): ServerElement[] {
  const byId = new Map(all.map(e => [e.id, e]));
  const missing = ids.filter(id => !byId.has(id));
  if (missing.length) throw new Error(`Not found: ${missing.join(', ')}`);
  const picked = new Set(ids);
  if (groups) {
    const wanted = new Set(ids.flatMap(id => byId.get(id)!.groupIds ?? []));
    for (const e of all) if (e.groupIds?.some(g => wanted.has(g))) picked.add(e.id);
  }
  for (const e of all) if (e.type === 'text' && e.containerId && picked.has(e.containerId)) picked.add(e.id);
  return all.filter(e => picked.has(e.id));
}

const noFrames = (targets: readonly ServerElement[], what: string): void => {
  if (targets.some(e => FRAME_TYPES.has(e.type))) throw new Error(`A frame cannot be ${what}`);
};

const outsideOf = (frame: { x: number; y: number; width: number; height: number }, shapes: readonly ServerElement[]): number =>
  shapes.filter(e => e.x < frame.x || e.y < frame.y || e.x + (e.width ?? 0) > frame.x + frame.width || e.y + (e.height ?? 0) > frame.y + frame.height).length;

export interface Adopted { moved: number; ids: string[]; frameGrew?: FrameGrowth; outside?: number; reassigned?: number }

// Puts elements on a frame without moving them. A frame grows right and down to hold them; what lies left of or above it
// stays outside and is clipped, which `outside` counts.
export async function moveElementsToFrame(ids: readonly string[], frameRef: string): Promise<Adopted> {
  const scope = await frameScope(frameRef);
  const targets = withCompanions(await getElements(), ids);
  noFrames(targets, 'put in a frame');
  const updated: ServerElement[] = [];
  const done: string[] = [];
  for (const e of targets) await step(async () => updated.push(await updateElementStrict({ id: e.id, frameId: scope.frame.id } as never)), done, e.id);
  const frameGrew = await growFrame(scope, updated);
  const reassigned = targets.filter(e => e.frameId && e.frameId !== scope.frame.id).length;
  const outside = outsideOf(frameGrew ? { x: frameGrew.to.canvasX, y: frameGrew.to.canvasY, width: frameGrew.to.width, height: frameGrew.to.height } : scope.frame, updated);
  return { moved: updated.length, ids: updated.map(e => e.id), ...(frameGrew ? { frameGrew } : {}), ...(outside ? { outside } : {}), ...(reassigned ? { reassigned } : {}) };
}

// A frame fitted around these elements, which then sit on it.
export async function addFrameAround(name: string, ids: readonly string[], padding = 40) {
  const all = await getElements();
  const targets = withCompanions(all, ids);
  noFrames(targets, 'wrapped in a frame');
  const minX = Math.min(...targets.map(e => e.x));
  const minY = Math.min(...targets.map(e => e.y));
  const maxX = Math.max(...targets.map(e => e.x + (e.width ?? 0)));
  const maxY = Math.max(...targets.map(e => e.y + (e.height ?? 0)));
  const place = { x: minX - padding, y: minY - padding, width: maxX - minX + 2 * padding, height: maxY - minY + 2 * padding };
  const overlaps = overlappingFrames(place, listFrames(all), '');
  const frame = await addFrame(name, {}, place);
  const done: string[] = [];
  // The frame exists by now, so a failure here leaves it behind with only some elements on it.
  for (const e of targets) await step(() => updateElementStrict({ id: e.id, frameId: frame.id } as never), done, e.id);
  const reassigned = targets.filter(e => e.frameId).length;
  return { frame, adopted: targets.length, ...(reassigned ? { reassigned } : {}), ...(overlaps.length ? { overlaps } : {}) };
}

// Deletes elements, the text labels bound to them and the arrows joined to them (an arrow with an end gone is left pointing at nothing).
export async function deleteElements(ids: readonly string[]): Promise<string[]> {
  const all = await getElements();
  const named = withCompanions(all, ids, false);
  noFrames(named, 'deleted here (use frame delete)');
  const gone = new Set(named.map(e => e.id));
  const joined = all.filter(e => (e.type === 'arrow' || e.type === 'line') && arrowEnds(e).some(end => end && gone.has(end)));
  const targets = withCompanions(all, [...gone, ...joined.map(e => e.id)], false);
  const done: string[] = [];
  for (const e of targets) await step(() => deleteElementStrict(e.id), done, e.id);
  return done;
}

// Writes are one element at a time, so a failure part way says what was already done instead of leaving that unsaid.
async function step(write: () => Promise<unknown>, done: string[], id: string): Promise<void> {
  try {
    await write();
  } catch (error) {
    throw new Error(`${(error as Error).message} (stopped at ${id}; already done: ${done.length ? done.join(', ') : 'none'})`);
  }
  done.push(id);
}

// Moves elements with their labels and groups (all of an outer group, as selecting one does). An arrow joined to a
// shape follows it (the server reroutes it); only a free arrow is moved by hand.
export async function moveElements(ids: readonly string[], dx: number, dy: number): Promise<string[]> {
  const all = await getElements();
  const named = withCompanions(all, ids);
  const going = new Set(named.map(e => e.id));
  // The server follows a joined arrow when its shapes move. One a browser saved whose two shapes both go is moved whole, after
  // them, so that its bends go too; it goes even if it was not named, and so does its label. Its size, points and pins are
  // sent as they were, because the server changed them while following each shape.
  type Joins = ServerElement & { startBinding?: { elementId?: string } | null; endBinding?: { elementId?: string } | null; start?: unknown; end?: unknown; points?: unknown; fixedSegments?: unknown };
  const whole = (all as Joins[]).filter(e => e.type === 'arrow' && !e.start && !e.end && [e.startBinding, e.endBinding].every(b => b?.elementId && going.has(b.elementId)));
  const unnamed = new Set(whole.filter(a => !going.has(a.id)).map(a => a.id));
  const labels = all.filter(e => e.type === 'text' && e.containerId && unnamed.has(e.containerId) && !going.has(e.id));
  const moved: string[] = [];
  for (const e of [...named, ...labels] as Joins[]) {
    if ((e.type === 'arrow' || e.type === 'line') && (e.startBinding || e.endBinding || e.start || e.end)) continue;
    await step(() => updateElementStrict({ id: e.id, x: e.x + dx, y: e.y + dy }), moved, e.id);
  }
  for (const e of whole) await step(() => updateElementStrict({ id: e.id, x: e.x + dx, y: e.y + dy, width: e.width, height: e.height, points: e.points, ...(e.fixedSegments ? { fixedSegments: e.fixedSegments } : {}) } as never), moved, e.id);
  return moved;
}

export async function reorderElements(ids: readonly string[], to: 'back' | 'front'): Promise<number> {
  return orderElementsStrict([...ids], to);
}

const LABELLED = new Set(['rectangle', 'diamond', 'ellipse']);

// Grows shapes so their labels fit; never shrinks, and leaves a shape alone when its label already fits or it is not a box.
// A shape on a frame that grows past it takes the frame along.
export async function fitToText(ids: readonly string[]): Promise<{ fitted: Array<{ id: string; from: { width: number; height: number }; to: { width: number; height: number } }>; frameGrew?: FrameGrowth[] }> {
  const all = await getElements();
  const bound = new Map(all.filter(e => e.type === 'text' && e.containerId).map(e => [e.containerId!, e]));
  const fitted = [];
  const grown = new Map<string, ServerElement[]>();
  for (const id of ids) {
    const shape = all.find(e => e.id === id);
    if (!shape) throw new Error(`Element ${id} not found`);
    const size = LABELLED.has(shape.type) ? fittedSize(shape, bound.get(id)) : null;
    if (!size) continue;
    const updated = await updateElementStrict({ id, ...size });
    fitted.push({ id, from: { width: shape.width ?? 0, height: shape.height ?? 0 }, to: size });
    if (shape.frameId) grown.set(shape.frameId, [...(grown.get(shape.frameId) ?? []), updated]);
  }
  const frameGrew: FrameGrowth[] = [];
  for (const [frame, shapes] of grown) {
    const growth = await growFrame(await frameScope(frame), shapes);
    if (growth) frameGrew.push(growth);
  }
  return { fitted, ...(frameGrew.length ? { frameGrew } : {}) };
}

// A true copy: the labels and groups come along, and what pointed between the originals points between the copies.
// A reference to something that was not copied is dropped rather than left pointing at the original.
export async function cloneElements(
  ids: readonly string[],
  options: { offsetX?: number; offsetY?: number; frame?: string } = {}
): Promise<{ copies: ServerElement[]; frameGrew?: FrameGrowth }> {
  const { offsetX = 20, offsetY = 20 } = options;
  const scope = options.frame === undefined ? undefined : await frameScope(options.frame);
  const originals = withCompanions(await getElements(), ids);
  noFrames(originals, 'copied');
  const newIds = new Map(originals.map(e => [e.id, generateId()]));
  const newGroups = new Map<string, string>();
  const group = (g: string): string => newGroups.get(g) ?? (newGroups.set(g, generateId()), newGroups.get(g)!);
  const remap = (id: string | null | undefined): string | null => (id && newIds.has(id) ? newIds.get(id)! : null);

  const copies = originals.map((original): ServerElement => {
    const copy = structuredClone(compactElement(original)) as Record<string, any>;
    const source = original as Record<string, any>;
    copy.id = newIds.get(original.id);
    copy.x = original.x + offsetX;
    copy.y = original.y + offsetY;
    if (original.groupIds) copy.groupIds = original.groupIds.map(group);
    if (original.containerId !== undefined) copy.containerId = remap(original.containerId);
    if (original.boundElements) copy.boundElements = original.boundElements.filter(b => newIds.has(b.id)).map(b => ({ ...b, id: newIds.get(b.id)! }));
    for (const key of ['startBinding', 'endBinding'] as const) {
      const binding = source[key];
      if (binding) copy[key] = newIds.has(binding.elementId) ? { ...binding, elementId: newIds.get(binding.elementId) } : null;
    }
    // The server binds an arrow by `start` and `end` as well, and would reattach a copy to the originals through them.
    for (const key of ['start', 'end'] as const) {
      const link = source[key];
      if (!link?.id) continue;
      if (newIds.has(link.id)) copy[key] = { ...link, id: newIds.get(link.id) };
      else delete copy[key];
    }
    // Two elements must not share a stacking index; the server and the page assign one.
    delete copy.index;
    if (scope) copy.frameId = scope.frame.id;
    return copy as ServerElement;
  });

  const created = await batchCreateElementsStrict(copies);
  const frameGrew = scope ? await growFrame(scope, created) : undefined;
  return { copies: created, ...(frameGrew ? { frameGrew } : {}) };
}
