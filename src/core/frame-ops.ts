import type { ServerElement } from '../types.js';
import { describeScene } from './describe.js';
import {
  createElementStrict, deleteElementStrict, getElements, listComments, updateElementStrict
} from './canvas-client.js';
import type { Frame } from './frames.js';
import {
  findFrame, frameToFit, fromFrameSpace, inFrame, listFrames, MAX_FRAME_NAME, nextFrameRect, overlappingFrames, pointInFrame, toFrameSpace
} from './frames.js';

export interface FrameScope { frame: Frame; frames: Frame[] }

type CanvasRect = { canvasX: number; canvasY: number; width: number; height: number };
export interface FrameGrowth { frame: string; from: CanvasRect; to: CanvasRect; overlaps?: string[] }

const canvasRect = (r: { x: number; y: number; width: number; height: number }): CanvasRect =>
  ({ canvasX: r.x, canvasY: r.y, width: r.width, height: r.height });

const describeFrame = (f: Frame, position: number) => ({ id: f.id, name: f.name, position, ...canvasRect(f) });

export async function frameScope(ref: string): Promise<FrameScope> {
  const frames = listFrames(await getElements());
  return { frame: findFrame(frames, ref), frames };
}

export function assertOnFrame(element: ServerElement, frame: Frame): void {
  if (element.frameId !== frame.id) {
    throw new Error(element.id === frame.id
      ? `${element.id} is the frame "${frame.name}" itself; it is positioned in canvas coordinates, so leave out the frame option (the frame itself can be resized or moved with update_element without it)`
      : `Element ${element.id} is not on frame "${frame.name}"`);
  }
}

export const intoFrame = (el: any, { frame }: FrameScope): any =>
  ({ ...fromFrameSpace({ ...el, x: el.x ?? 0, y: el.y ?? 0 }, frame), frameId: frame.id });

// A frame clips what lies outside it, so the frame grows to hold what was just added or moved. from/to are canvas coordinates.
export async function growFrame({ frame, frames }: FrameScope, shapes: ServerElement[]): Promise<FrameGrowth | undefined> {
  const grown = frameToFit(frame, shapes);
  if (!grown) return undefined;
  await updateElementStrict({ id: frame.id, ...grown });
  const overlaps = overlappingFrames(grown, frames, frame.id);
  return { frame: frame.name, from: canvasRect(frame), to: canvasRect(grown), ...(overlaps.length ? { overlaps } : {}) };
}

export const overlapWarning = (frame: string, overlaps: readonly string[]): string =>
  `warning: frame "${frame}" now overlaps ${overlaps.map(n => `"${n}"`).join(', ')}; move one of them`;

export async function listFrameSummaries() {
  const [elements, comments] = await Promise.all([getElements(), listComments('open')]);
  const frames = listFrames(elements);
  const byId = new Map(elements.map(e => [e.id, e]));
  return frames.map((p, i) => {
    const overlaps = overlappingFrames(p, frames, p.id);
    return {
      ...describeFrame(p, i + 1),
      ...(overlaps.length ? { overlaps } : {}),
      elements: elements.filter(e => e.frameId === p.id).length,
      openComments: comments.filter(c => {
        const anchor = c.anchorElementId ? byId.get(c.anchorElementId) : undefined;
        return pointInFrame(anchor ? { x: anchor.x + (c.dx ?? 0), y: anchor.y + (c.dy ?? 0) } : c, p);
      }).length
    };
  });
}

// `hint` names the option that keeps the reader in these coordinates.
export async function describeFrameScene(ref: string, hint: string): Promise<string> {
  const elements = await getElements();
  const frame = findFrame(listFrames(elements), ref);
  return `Frame "${frame.name}", ${frame.width}x${frame.height}. Positions are relative to the frame's top-left corner, which is (0, 0); ${hint}\n\n` +
    describeScene(elements.filter(e => inFrame(e, frame)).map(e => toFrameSpace(e, frame)));
}

async function numberFrames(elements: readonly ServerElement[], orderedIds: readonly string[]): Promise<void> {
  for (const [index, id] of orderedIds.entries()) {
    const frame = elements.find(e => e.id === id);
    if (frame && frame.customData?.frameOrder !== index) {
      await updateElementStrict({ id, customData: { ...(frame.customData ?? {}), frameOrder: index } } as never);
    }
  }
}

// `place` puts the frame at exactly this rectangle (canvas coordinates) instead of in free space to the right.
export async function addFrame(name: string, size: { width?: number; height?: number }, place?: { x: number; y: number; width: number; height: number }) {
  if (name.length > MAX_FRAME_NAME) throw new Error(`A frame name is at most ${MAX_FRAME_NAME} characters (it is its label in the side panel): "${name.slice(0, 30)}…" has ${name.length}`);
  const elements = await getElements();
  const frames = listFrames(elements);
  if (frames.some(p => p.name.toLowerCase() === name.toLowerCase())) throw new Error(`A frame named "${name}" already exists`);
  const rect = place ?? nextFrameRect(frames, elements, size);
  await numberFrames(elements, frames.map(p => p.id));
  const created = await createElementStrict({ type: 'frame', name, customData: { frameOrder: frames.length }, ...rect } as never);
  return describeFrame({ id: created.id, name, ...rect }, frames.length + 1);
}

export async function reorderFrame(ref: string, slot: number): Promise<string[]> {
  const elements = await getElements();
  const frames = listFrames(elements);
  if (slot > frames.length) throw new Error(`There are ${frames.length} frames; position ${slot} does not exist`);
  const target = findFrame(frames, ref);
  const ids = frames.map(p => p.id).filter(id => id !== target.id);
  ids.splice(slot - 1, 0, target.id);
  await numberFrames(elements, ids);
  return ids.map(id => frames.find(p => p.id === id)!.name);
}

export async function deleteFrame(ref: string): Promise<{ deleted: string; elements: number }> {
  const elements = await getElements();
  const target = findFrame(listFrames(elements), ref);
  const doomed = elements.filter(e => inFrame(e, target));
  for (const element of doomed) await deleteElementStrict(element.id);
  return { deleted: target.name, elements: doomed.length - 1 };
}
