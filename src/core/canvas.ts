import { randomUUID } from 'node:crypto';
import type { CanvasComment, ExcalidrawFile, ServerElement, Snapshot } from '../types.js';

// Everything one canvas holds; code that touches a scene takes it as a parameter.
export interface Canvas {
  id: string;
  /** Stays with the canvas and is written into the pictures it exports; a copy gets its own. */
  uid: string;
  name: string;
  createdAt: string;
  /** The group it is listed under, one level deep; a folder exists while some canvas names it. */
  folder?: string;
  // Where its state is saved, or null when nothing is persisted.
  dir: string | null;
  elements: Map<string, ServerElement>;
  files: Map<string, ExcalidrawFile>;
  snapshots: Map<string, Snapshot>;
  comments: Map<string, CanvasComment>;
}

export function createCanvas(id: string, name: string, dir: string | null, createdAt = new Date().toISOString(), uid: string = randomUUID()): Canvas {
  return { id, uid, name, createdAt, dir, elements: new Map(), files: new Map(), snapshots: new Map(), comments: new Map() };
}
