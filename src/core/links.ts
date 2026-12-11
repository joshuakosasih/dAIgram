import type { ServerElement } from '../types.js';
import { listFrames } from './frames.js';

/** A link to another element of the scene, in the form Excalidraw's own element links have, without a host, so it holds wherever the canvas is served. */
export const linkTo = (elementId: string): string => `?element=${encodeURIComponent(elementId)}`;

export function linkedElement(link: string | null | undefined): string | undefined {
  const found = /[?&]element=([^&#]+)/.exec(link ?? '');
  return found ? decodeURIComponent(found[1]!) : undefined;
}

/** What a node's link can name on the canvas: a frame by its name, or any element by its id; a frame's name comes first. */
export function linkTargets(all: readonly ServerElement[]): Map<string, string> {
  const targets = new Map(all.map(e => [e.id, e.id]));
  for (const frame of listFrames(all)) targets.set(frame.name, frame.id);
  return targets;
}
