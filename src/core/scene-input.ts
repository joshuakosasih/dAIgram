import { isPng, extractPngScene } from './png-scene.js';
import { isObsidianExcalidrawMd, extractSceneJsonFromObsidianMd } from './obsidian-md.js';

// Decode file bytes before parsing JSON; raw data remains a text-only input.
export function decodeSceneInput(input: Buffer | string): string {
  if (Buffer.isBuffer(input) && isPng(input)) {
    return extractPngScene(input);
  }
  const text = typeof input === 'string' ? input : input.toString('utf-8');
  return isObsidianExcalidrawMd(text) ? extractSceneJsonFromObsidianMd(text) : text;
}

// Excalidraw discards these when it opens a scene: a line of fewer than two points, and a picture, frame or empty text of no size.
const drawsNothing = (element: Record<string, any>): boolean => {
  if (element.type === 'freedraw') return !(element.points?.length >= 2);
  if (element.type === 'arrow' || element.type === 'line') return Array.isArray(element.points) && element.points.length < 2;
  if (element.width !== 0 || element.height !== 0) return false;
  return ['image', 'frame', 'magicframe'].includes(element.type) || (element.type === 'text' && !element.text);
};

/** The elements that show, none of them left on a frame that does not. */
export function withoutUndrawn<T extends Record<string, any>>(elements: readonly T[], keep?: (element: T) => boolean): T[] {
  const drops = (el: T): boolean => drawsNothing(el) && !keep?.(el);
  const unseen = new Set(elements.filter(drops).map(el => el.id));
  return elements.filter(el => !drops(el)).map(el => (el.frameId && unseen.has(el.frameId) ? { ...el, frameId: null } : el));
}
