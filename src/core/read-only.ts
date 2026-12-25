import type { IncomingHttpHeaders } from 'http';
import type { ServerElement, ExcalidrawFile, WebSocketMessage, ElementsSyncedMessage } from '../types.js';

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
  'GET /api/export/options',
  'POST /api/export/image',
]);

export const readOnlyAllows = (method: string, path: string): boolean => ALLOWED.has(`${method === 'HEAD' ? 'GET' : method} ${path}`);

// The WebSocket messages a read-only tab is sent: the scene, and nothing about comments, selection or what an agent asks of a tab.
const VIEWER_MESSAGES = new Set([
  'elements_synced', 'element_created', 'element_updated', 'element_deleted', 'elements_batch_created', 'canvas_cleared', 'files_added',
]);

export const liveElements = (elements: Iterable<ServerElement>): ServerElement[] => [...elements].filter(element => !element.isDeleted);

const removal = (element: ServerElement): WebSocketMessage => ({ type: 'element_deleted', elementId: element.id });

// What a viewer is sent in place of a message to the tabs: nothing deleted, though one that just was is still taken off its page,
// and no picture the scene does not show.
export function viewerMessages(message: WebSocketMessage, elements: ReadonlyMap<string, ServerElement>, files: ReadonlyMap<string, ExcalidrawFile>): WebSocketMessage[] {
  if (!VIEWER_MESSAGES.has(message.type)) return [];
  switch (message.type) {
    case 'element_created':
    case 'element_updated':
      return [message.element.isDeleted ? removal(message.element) : message];
    case 'elements_batch_created':
      return [{ ...message, elements: liveElements(message.elements) }, ...(message.elements as ServerElement[]).filter(e => e.isDeleted).map(removal)];
    case 'elements_synced': {
      const { from: _from, ...change } = message as ElementsSyncedMessage & { from?: unknown };
      const deleted = change.elements.filter(e => e.isDeleted).map(e => e.id);
      return [{
        ...change,
        elements: liveElements(change.elements),
        deletedIds: [...change.deletedIds, ...deleted],
        order: change.order.filter(id => !elements.get(id)?.isDeleted),
      } as ElementsSyncedMessage];
    }
    case 'files_added': {
      const shown = shownFiles(elements.values(), files);
      const wanted = (message.files as Array<{ id?: string } | null>).map(file => shown[file?.id ?? '']).filter(Boolean);
      return wanted.length > 0 ? [{ ...message, files: wanted }] : [];
    }
    default:
      return [message];
  }
}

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
