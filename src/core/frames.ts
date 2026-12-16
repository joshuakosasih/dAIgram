import type { ServerElement } from '../types.js';

/** A long name makes the tab bar scroll; keep it in step with frontend/src/utils/frames.ts. */
export const MAX_FRAME_NAME = 24;

// Every top-level frame is a tab. Keep the ordering rule in step with frontend/src/utils/frames.ts.
export interface Frame {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

const orderOf = (e: ServerElement): number =>
  typeof e.customData?.frameOrder === 'number' && Number.isFinite(e.customData.frameOrder) ? e.customData.frameOrder : Infinity;

// Tab order is stored on the frame (customData.frameOrder), not derived from where frames sit. Frames without
// one come after the numbered ones, in the order they were created.
export function listFrames(elements: readonly ServerElement[]): Frame[] {
  const frames = elements
    .map((e, index) => ({ e, index }))
    .filter(({ e }) => !e.isDeleted && e.type === 'frame')
    .sort((a, b) => {
      const [oa, ob] = [orderOf(a.e), orderOf(b.e)];
      return oa !== ob ? (oa < ob ? -1 : 1) : a.index - b.index;
    })
    .map(({ e }) => e);
  return frames.map((f, index) => ({
    id: f.id,
    name: (f as { name?: string }).name?.trim() || `Frame ${index + 1}`,
    x: f.x,
    y: f.y,
    width: f.width ?? 0,
    height: f.height ?? 0
  }));
}

// By id, or by name ignoring case; a name shared by two frames is refused so a command never guesses.
export function findFrame(frames: readonly Frame[], ref: string): Frame {
  const byId = frames.find(p => p.id === ref);
  if (byId) return byId;
  const named = frames.filter(p => p.name.toLowerCase() === ref.toLowerCase());
  if (named.length === 1) return named[0]!;
  const known = frames.map(p => `"${p.name}"`).join(', ') || 'none';
  throw new Error(named.length > 1 ? `Several frames are named "${ref}"; use an id` : `No frame "${ref}". Frames: ${known}`);
}

// The frame grown just enough to hold the shapes, or null when they already fit. A frame clips what lies outside
// it. Only the right and bottom edges move: the top-left corner is the origin of frame coordinates and stays put.
// An arrow or line that runs left or up keeps its start in x and y with a positive width, so only its points say where it reaches.
const reach = (e: ServerElement, axis: 0 | 1, size: number | undefined): number => {
  const points = (e as { points?: Array<[number, number]> }).points;
  const start = axis === 0 ? e.x : e.y;
  return points && points.length > 0 ? start + Math.max(...points.map(p => p[axis])) : start + (size ?? 0);
};
const rightOf = (e: ServerElement): number => reach(e, 0, e.width);
const bottomOf = (e: ServerElement): number => reach(e, 1, e.height);

export function frameToFit(frame: Frame, shapes: readonly ServerElement[], pad = 48): Omit<Frame, 'id' | 'name'> | null {
  const live = shapes.filter(e => !e.isDeleted);
  if (live.length === 0) return null;
  const maxX = Math.max(...live.map(e => rightOf(e)));
  const maxY = Math.max(...live.map(e => bottomOf(e)));
  const wider = maxX > frame.x + frame.width;
  const taller = maxY > frame.y + frame.height;
  if (!wider && !taller) return null;
  return {
    x: frame.x,
    y: frame.y,
    width: wider ? maxX + pad - frame.x : frame.width,
    height: taller ? maxY + pad - frame.y : frame.height
  };
}

export const toFrameSpace = <T extends { x: number; y: number }>(element: T, frame: Frame): T =>
  ({ ...element, x: element.x - frame.x, y: element.y - frame.y });

export function fromFrameSpace<T extends { x?: unknown; y?: unknown }>(fields: T, frame: Frame): T {
  const out: Record<string, unknown> = { ...fields };
  for (const [axis, origin] of [['x', frame.x], ['y', frame.y]] as const) {
    const value = fields[axis];
    if (typeof value !== 'number') continue;
    if (value < 0) throw new Error(`${axis} is relative to the top-left corner of frame "${frame.name}", which is (0, 0); ${value} is outside it`);
    out[axis] = origin + value;
  }
  return out as T;
}

export const inFrame = (element: ServerElement, frame: Frame): boolean => element.id === frame.id || element.frameId === frame.id;

export const pointInFrame = (point: { x: number; y: number }, frame: Frame): boolean =>
  point.x >= frame.x && point.x <= frame.x + frame.width && point.y >= frame.y && point.y <= frame.y + frame.height;

// A frame has room to grow before it meets the next one, so frames start a good way apart.
const FRAME_GAP = 1600;
const FRAME_WIDTH = 1600;
const FRAME_HEIGHT = 1000;

export const overlappingFrames = (rect: Omit<Frame, 'id' | 'name'>, frames: readonly Frame[], exceptId: string): string[] =>
  frames
    .filter(p => p.id !== exceptId && p.x < rect.x + rect.width && p.x + p.width > rect.x && p.y < rect.y + rect.height && p.y + p.height > rect.y)
    .map(p => p.name);

// Whole numbers: stored frame coordinates stay readable.
export function nextFrameRect(frames: readonly Frame[], elements: readonly ServerElement[], size?: { width?: number; height?: number }): Omit<Frame, 'id' | 'name'> {
  const live = elements.filter(e => !e.isDeleted);
  const last = frames[frames.length - 1];
  const width = size?.width ?? FRAME_WIDTH;
  const height = size?.height ?? FRAME_HEIGHT;
  let x = 0;
  let y = 0;
  if (last) {
    x = Math.ceil(Math.max(...frames.map(p => p.x + p.width)) + FRAME_GAP);
    y = Math.round(last.y);
  } else if (live.length > 0) {
    x = Math.ceil(Math.max(...live.map(e => e.x + (e.width ?? 0))) + FRAME_GAP);
    y = Math.round(Math.min(...live.map(e => e.y)));
  }
  const blocked = (rx: number): boolean => live.some(e =>
    e.x < rx + width && e.x + (e.width ?? 0) > rx && e.y < y + height && e.y + (e.height ?? 0) > y);
  for (let i = 0; i < 200 && blocked(x); i++) x += width + FRAME_GAP;
  return { x, y, width, height };
}
