import type { IncomingHttpHeaders } from 'http';
import type { ServerElement, ExcalidrawFile } from '../types.js';

// A request carrying this header may only look; a proxy in front adds it. Any value counts, so it can restrict but never grant.
export const READ_ONLY_HEADER = 'x-daigram-read-only';

export const isReadOnly = (headers: IncomingHttpHeaders): boolean => headers[READ_ONLY_HEADER] !== undefined;

// Everything a read-only request may ask for, besides the page's static files. A route not listed here is refused.
const ALLOWED = new Set([
  'GET /',
  'GET /api/mode',
  'GET /api/elements',
  'GET /api/files',
  'GET /api/evidence',
  'GET /api/nav',
  'POST /api/export/image',
]);

export const readOnlyAllows = (method: string, path: string): boolean => ALLOWED.has(`${method === 'HEAD' ? 'GET' : method} ${path}`);

// The WebSocket messages a read-only tab is sent: the scene, and nothing about comments, selection or what an agent asks of a tab.
export const VIEWER_MESSAGES = new Set([
  'initial_elements', 'sync_status', 'scene_replaced', 'element_created', 'element_updated', 'element_deleted',
  'elements_batch_created', 'canvas_cleared', 'files_added', 'file_deleted',
]);

// A removed picture stays in the canvas's files, so a viewer is given only those still on the canvas.
export function shownFiles(elements: Iterable<ServerElement>, files: ReadonlyMap<string, ExcalidrawFile>): Record<string, ExcalidrawFile> {
  const shown: Record<string, ExcalidrawFile> = {};
  for (const element of elements) {
    const id = (element as { fileId?: unknown }).fileId;
    const file = !element.isDeleted && typeof id === 'string' ? files.get(id) : undefined;
    if (file) shown[file.id] = file;
  }
  return shown;
}
