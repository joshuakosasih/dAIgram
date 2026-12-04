import type { CanvasComment, ExcalidrawFile, ServerElement, Snapshot } from '../types.js';

// Everything one canvas holds; code that touches a scene takes it as a parameter.
export interface Canvas {
  id: string;
  name: string;
  createdAt: string;
  // Where its state is saved, or null when nothing is persisted.
  dir: string | null;
  elements: Map<string, ServerElement>;
  files: Map<string, ExcalidrawFile>;
  snapshots: Map<string, Snapshot>;
  comments: Map<string, CanvasComment>;
}

export function createCanvas(id: string, name: string, dir: string | null, createdAt = new Date().toISOString()): Canvas {
  return { id, name, createdAt, dir, elements: new Map(), files: new Map(), snapshots: new Map(), comments: new Map() };
}
