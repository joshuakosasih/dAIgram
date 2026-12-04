import { getElements, listComments, resolveComment } from './canvas-client.js';
import { findFrame, listFrames, pointInFrame, toFrameSpace } from './frames.js';

export async function describeComments(status?: 'open' | 'resolved', frameRef?: string): Promise<unknown[]> {
  const [comments, elements] = await Promise.all([listComments(status), getElements()]);
  const byId = new Map(elements.map(element => [element.id, element]));
  const frame = frameRef ? findFrame(listFrames(elements), frameRef) : undefined;
  const described = comments.map(c => {
    const anchor = c.anchorElementId ? byId.get(c.anchorElementId) : undefined;
    const { x, y, anchorElementId, dx, dy, ...rest } = c;
    return {
      ...rest,
      at: anchor ? { x: anchor.x + (dx ?? 0), y: anchor.y + (dy ?? 0) } : { x, y },
      element: anchor
        ? { id: anchor.id, type: anchor.type, text: (anchor as any).text, x: anchor.x, y: anchor.y, width: anchor.width, height: anchor.height }
        : null,
      ...(anchorElementId && !anchor ? { elementDeleted: true } : {})
    };
  });
  return frame
    ? described.filter(c => pointInFrame(c.at, frame)).map(c => ({ ...c, at: toFrameSpace(c.at, frame), element: c.element && toFrameSpace(c.element, frame) }))
    : described;
}

export async function resolveComments(ids: readonly string[], note?: string): Promise<string[]> {
  const resolved: string[] = [];
  for (const id of ids) {
    try {
      await resolveComment(id, note);
    } catch (error) {
      throw new Error(`${(error as Error).message} (${id}); already resolved: ${resolved.join(', ') || 'none'}`);
    }
    resolved.push(id);
  }
  return resolved;
}
