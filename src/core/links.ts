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

/** How names are compared: not by case, a step's "1. " or the spacing. */
export const norm = (text: string | undefined): string => (text ?? '').toLowerCase().replace(/^\d+\.\s+/, '').replace(/\s+/g, ' ').trim();

/** What a link names, as an element id: a node by its id, else a frame by its name or an element by its id, else the one node with that label. */
export function resolveLink(ref: string, nodes: ReadonlyArray<{ id: string; label?: string; element: string }>, targets: ReadonlyMap<string, string>): string | undefined {
  const labelled = nodes.filter(n => norm(n.label ?? n.id) === norm(ref));
  return nodes.find(n => n.id === ref)?.element ?? targets.get(ref) ?? (labelled.length === 1 ? labelled[0]!.element : undefined);
}
