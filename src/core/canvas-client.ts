import type { Comparison } from './diagram-compare.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import logger from '../utils/logger.js';
import { ServerElement, ExportImageOptions, CanvasComment } from '../types.js';
import { CANVAS_ID, EXPRESS_SERVER_URL, ENABLE_CANVAS_SYNC } from './config.js';
import { MAIN_CANVAS_ID, invalidCanvasIdMessage, isCanvasId } from './canvas-id.js';
import { canvasFetch } from './request-headers.js';

// Which canvas a chain of calls talks to: the one it was run for, else the process's own (CANVAS_ID).
// The server's AI runs are the only callers that need more than one at a time.
const runningFor = new AsyncLocalStorage<string>();
export const withCanvas = <T>(id: string, run: () => T): T => runningFor.run(id, run);
// An id goes straight into a URL, so one with a slash or dots could address a different route.
const checkedId = (id: string): string => {
  if (!isCanvasId(id)) throw new Error(invalidCanvasIdMessage(id));
  return id;
};
export const canvasPath = (): string => {
  const id = checkedId(runningFor.getStore() ?? CANVAS_ID);
  return id === MAIN_CANVAS_ID ? '' : `/c/${id}`;
};
// An id from a tool call is one path segment: unencoded, "../.." in it reaches another canvas or route once fetch resolves the URL.
// Nor may it spell a route beside /:id ("clear" wipes the canvas). Routes match the raw path in any case and ids are
// decoded after, so an encoded first letter reaches /:id with the id intact.
const ROUTE_WORDS = /^(batch|clear|from-mermaid|order|route|search|select|sync)$/i;
const segment = (id: string): string => {
  if (id === '' || id === '.' || id === '..') throw new Error(`"${id}" is not an id`);
  if (ROUTE_WORDS.test(id)) return `%${id.charCodeAt(0).toString(16)}${encodeURIComponent(id.slice(1))}`;
  return encodeURIComponent(id);
};
const canvasBase = (): string => `${EXPRESS_SERVER_URL}${canvasPath()}`;

// API Response types
export interface ApiResponse {
  success: boolean;
  element?: ServerElement;
  elements?: ServerElement[];
  message?: string;
  error?: string;
  count?: number;
}

export interface MermaidResponse extends ApiResponse {
  elementIds?: string[];
  fileCount?: number;
}

export interface SyncResponse {
  element?: ServerElement;
  elements?: ServerElement[];
}

// Helper functions to sync with Express server (canvas)
export async function syncToCanvas(operation: string, data: any): Promise<SyncResponse | null> {
  if (!ENABLE_CANVAS_SYNC) {
    logger.debug('Canvas sync disabled, skipping');
    return null;
  }

  try {
    let url: string;
    let options: any;

    switch (operation) {
      case 'create':
        url = `${canvasBase()}/api/elements`;
        options = {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
        };
        break;

      case 'update':
        url = `${canvasBase()}/api/elements/${segment(data.id)}`;
        options = {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
        };
        break;

      case 'delete':
        url = `${canvasBase()}/api/elements/${segment(data.id)}`;
        options = { method: 'DELETE' };
        break;

      case 'batch_create':
        url = `${canvasBase()}/api/elements/batch`;
        options = {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ elements: data })
        };
        break;

      case 'replace_elements':
        url = `${canvasBase()}/api/elements/batch`;
        options = {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ elements: data, replace: true })
        };
        break;

      default:
        logger.warn(`Unknown sync operation: ${operation}`);
        return null;
    }

    await assertCanvasIdentity();

    logger.debug(`Syncing to canvas: ${operation}`, { url, data });
    const response = await canvasFetch(url, options);

    // Parse JSON response regardless of HTTP status
    const result = await response.json() as ApiResponse;

    if (!response.ok) {
      logger.warn(`Canvas sync returned error status: ${response.status}`, result);
      throw new Error(result.error || `Canvas sync failed: ${response.status} ${response.statusText}`);
    }

    logger.debug(`Canvas sync successful: ${operation}`, result);
    return result as SyncResponse;

  } catch (error) {
    logger.warn(`Canvas sync failed for ${operation}:`, (error as Error).message);
    // Don't throw - we want MCP operations to work even if canvas is unavailable
    return null;
  }
}

// Helper to sync element creation to canvas.
// Sync disabled = deliberate no-op (echo the input, legacy behavior);
// sync enabled but failed = null, so callers report the failure instead of
// claiming "synced to canvas" for an element that never landed.
export async function createElementOnCanvas(elementData: ServerElement): Promise<ServerElement | null> {
  if (!ENABLE_CANVAS_SYNC) return elementData;
  const result = await syncToCanvas('create', elementData);
  return result?.element ?? null;
}

// Helper to sync element update to canvas
export async function updateElementOnCanvas(elementData: Partial<ServerElement> & { id: string }): Promise<ServerElement | null> {
  const result = await syncToCanvas('update', elementData);
  return result?.element || null;
}

// Helper to sync element deletion to canvas
export async function deleteElementOnCanvas(elementId: string): Promise<any> {
  const result = await syncToCanvas('delete', { id: elementId });
  return result;
}

// Helper to sync batch creation to canvas (same failure semantics as
// createElementOnCanvas: disabled = echo, failed = null)
export async function batchCreateElementsOnCanvas(elementsData: ServerElement[]): Promise<ServerElement[] | null> {
  if (!ENABLE_CANVAS_SYNC) return elementsData;
  const result = await syncToCanvas('batch_create', elementsData);
  return result?.elements ?? null;
}

// Atomically replace the canvas only after the server validates and prepares
// the complete incoming batch. This prevents a rejected import from erasing
// the scene that was already on the canvas.
export async function replaceElementsOnCanvas(elementsData: ServerElement[]): Promise<ServerElement[] | null> {
  if (!ENABLE_CANVAS_SYNC) return elementsData;
  const result = await syncToCanvas('replace_elements', elementsData);
  return result?.elements ?? null;
}

// Helper to fetch element from canvas
export async function getElementFromCanvas(elementId: string): Promise<ServerElement | null> {
  if (!ENABLE_CANVAS_SYNC) {
    logger.debug('Canvas sync disabled, skipping fetch');
    return null;
  }

  try {
    await assertCanvasIdentity();
    const response = await canvasFetch(`${canvasBase()}/api/elements/${segment(elementId)}`);
    if (!response.ok) {
      logger.warn(`Failed to fetch element ${elementId}: ${response.status}`);
      return null;
    }
    const data = await response.json() as { element?: ServerElement };
    return data.element || null;
  } catch (error) {
    logger.error('Error fetching element from canvas:', error);
    return null;
  }
}

// ---- Typed REST wrappers shared by the MCP server and CLI ----

async function requestJson<T>(path: string, init?: RequestInit, base: string = canvasBase()): Promise<T> {
  await assertCanvasIdentity();
  const response = await canvasFetch(`${base}${path}`, init);
  const data = await response.json().catch(() => null) as any;
  if (!response.ok) {
    throw new Error(data?.error || `HTTP server error: ${response.status} ${response.statusText}`);
  }
  return data as T;
}

// Managing canvases is a server-level call: it does not belong to any one canvas.
export interface CanvasInfo {
  id: string;
  /** Never reused, unlike the id of a removed canvas. */
  uid: string;
  name: string;
  createdAt: string;
  updatedAt?: string;
}

const manageCanvases = <T>(path: string, method: string, body?: unknown): Promise<T> =>
  requestJson<T>(`/api/canvases${path}`, {
    method,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  }, EXPRESS_SERVER_URL);

const oneCanvas = async (call: Promise<{ canvas?: CanvasInfo }>): Promise<CanvasInfo> => {
  const { canvas } = await call;
  if (!canvas) throw new Error('The canvas server returned no canvas');
  return canvas;
};

export const listCanvases = async (): Promise<CanvasInfo[]> => (await manageCanvases<{ canvases: CanvasInfo[] }>('', 'GET')).canvases;
export const createCanvas = (name: string): Promise<CanvasInfo> => oneCanvas(manageCanvases<{ canvas: CanvasInfo }>('', 'POST', { name }));
export const renameCanvas = (id: string, name: string): Promise<CanvasInfo> => oneCanvas(manageCanvases<{ canvas: CanvasInfo }>(`/${checkedId(id)}`, 'PUT', { name }));
export const duplicateCanvas = (id: string, name?: string): Promise<CanvasInfo> => oneCanvas(manageCanvases<{ canvas: CanvasInfo }>(`/${checkedId(id)}/duplicate`, 'POST', { name }));
export const deleteCanvas = (id: string): Promise<CanvasInfo> => oneCanvas(manageCanvases<{ canvas: CanvasInfo }>(`/${checkedId(id)}`, 'DELETE'));

export async function compareScenes(body: { before: string | object[]; after?: string | object[]; pictures?: boolean; frame?: string }): Promise<Comparison & { pictures?: { before: string; after: string } }> {
  const { success: _success, ...result } = await requestJson<Comparison & { success: boolean; pictures?: { before: string; after: string } }>('/api/compare', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return result;
}

export async function getElements(): Promise<ServerElement[]> {
  const data = await requestJson<ApiResponse>('/api/elements');
  return data.elements || [];
}

// Puts native Excalidraw elements on the canvas exactly as they are, as the editor's own save does: `apply` and `import`
// would normalise them on the way.
export async function syncElements(elements: readonly object[]): Promise<void> {
  await requestJson('/api/elements/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ elements }) });
}

export async function searchElements(queryParams: URLSearchParams): Promise<ServerElement[]> {
  const data = await requestJson<ApiResponse>(`/api/elements/search?${queryParams}`);
  return data.elements || [];
}

export async function clearCanvas(): Promise<ApiResponse> {
  return requestJson<ApiResponse>('/api/elements/clear', { method: 'DELETE' });
}

export async function getCanvasSelection(): Promise<string[]> {
  const data = await requestJson<{ success: boolean; selectedElementIds: string[] }>('/api/selection');
  return data.selectedElementIds || [];
}

export async function getFiles(): Promise<Record<string, any>> {
  const data = await requestJson<{ files?: Record<string, any> }>('/api/files');
  return data.files || {};
}

export async function postFiles(files: any[]): Promise<void> {
  await requestJson('/api/files', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(files)
  });
}

export interface ExportImageResult {
  success: boolean;
  format: string;
  data: string;
  renderer?: 'node' | 'browser';
  width?: number;
  height?: number;
  warnings?: string[];
}

export async function exportImage(options: ExportImageOptions): Promise<ExportImageResult>;
export async function exportImage(format: 'png' | 'svg', background?: boolean): Promise<ExportImageResult>;
export async function exportImage(arg: ExportImageOptions | 'png' | 'svg', background = true): Promise<ExportImageResult> {
  const body: ExportImageOptions = typeof arg === 'string' ? { format: arg, background } : arg;
  return requestJson('/api/export/image', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
}

export async function setViewport(params: Record<string, unknown>): Promise<{ success: boolean; message?: string }> {
  return requestJson('/api/viewport', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  });
}

export async function saveSnapshot(name: string): Promise<any> {
  return requestJson('/api/snapshots', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name })
  });
}

export async function listSnapshots(): Promise<{ success: boolean; snapshots: any[]; count: number }> {
  return requestJson('/api/snapshots');
}

export async function getSnapshot(name: string): Promise<{ name: string; elements: ServerElement[]; createdAt: string }> {
  const data = await requestJson<{ success: boolean; snapshot: { name: string; elements: ServerElement[]; createdAt: string } }>(
    `/api/snapshots/${segment(name)}`
  );
  return data.snapshot;
}

const jsonBody = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});

export async function listComments(status?: 'open' | 'resolved'): Promise<CanvasComment[]> {
  const data = await requestJson<{ comments: CanvasComment[] }>(`/api/comments${status ? `?status=${status}` : ''}`);
  return data.comments;
}

export async function addComment(body: Record<string, unknown>): Promise<CanvasComment> {
  return (await requestJson<{ comment: CanvasComment }>('/api/comments', jsonBody('POST', body))).comment;
}

export async function replyToComment(id: string, text: string): Promise<CanvasComment> {
  const path = `/api/comments/${segment(id)}/messages`;
  return (await requestJson<{ comment: CanvasComment }>(path, jsonBody('POST', { text, from: 'agent' }))).comment;
}

export async function resolveComment(id: string, note?: string): Promise<CanvasComment> {
  const path = `/api/comments/${segment(id)}/resolve`;
  return (await requestJson<{ comment: CanvasComment }>(path, jsonBody('POST', { note, from: 'agent' }))).comment;
}

export async function reopenComment(id: string): Promise<CanvasComment> {
  const path = `/api/comments/${segment(id)}/reopen`;
  return (await requestJson<{ comment: CanvasComment }>(path, jsonBody('POST', {}))).comment;
}

export async function deleteComment(id: string): Promise<void> {
  await requestJson(`/api/comments/${segment(id)}`, { method: 'DELETE' });
}

export async function sendMermaid(mermaidDiagram: string, config?: Record<string, unknown>): Promise<MermaidResponse> {
  return requestJson<MermaidResponse>('/api/elements/from-mermaid', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mermaidDiagram, config })
  });
}

// ---- Strict CRUD variants (throw on failure) ----
// syncToCanvas deliberately swallows errors so MCP tools degrade gracefully;
// the CLI wants hard failures with real error messages instead.

export async function createElementStrict(element: ServerElement): Promise<ServerElement> {
  const data = await requestJson<ApiResponse>('/api/elements', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(element)
  });
  return data.element!;
}

export async function updateElementStrict(element: Partial<ServerElement> & { id: string }): Promise<ServerElement> {
  const data = await requestJson<ApiResponse>(`/api/elements/${segment(element.id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(element)
  });
  return data.element!;
}

export async function deleteElementStrict(id: string): Promise<ApiResponse> {
  return requestJson<ApiResponse>(`/api/elements/${segment(id)}`, { method: 'DELETE' });
}

export async function getElementStrict(id: string): Promise<ServerElement> {
  const data = await requestJson<ApiResponse>(`/api/elements/${segment(id)}`);
  if (!data.element) {
    throw new Error(`Element ${id} not found`);
  }
  return data.element;
}

export async function batchCreateElementsStrict(elements: ServerElement[]): Promise<ServerElement[]> {
  const data = await requestJson<ApiResponse>('/api/elements/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ elements })
  });
  return data.elements || [];
}

// Strict counterpart of replaceElementsOnCanvas: the server validates the whole
// batch before clearing, so a rejected restore leaves the canvas untouched.
export async function replaceElementsStrict(elements: ServerElement[]): Promise<ServerElement[]> {
  const data = await requestJson<ApiResponse>('/api/elements/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ elements, replace: true })
  });
  return data.elements || [];
}

export async function selectElements(ids: string[]): Promise<void> {
  await requestJson<ApiResponse>('/api/elements/select', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids })
  });
}

export async function orderElementsStrict(ids: string[], to: 'back' | 'front'): Promise<number> {
  const data = await requestJson<ApiResponse>('/api/elements/order', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids, to })
  });
  return data.count ?? 0;
}

export async function routeArrowsStrict(ids?: string[], trunk?: boolean): Promise<{ routed: string[]; skipped: Array<{ id: string; reason: string }> }> {
  return requestJson('/api/elements/route', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...(ids ? { ids } : {}), ...(trunk ? { trunk } : {}) })
  });
}

// Identity marker the canvas server puts in /health (v1.1+)
export const CANVAS_SERVICE_NAME = 'daigram-canvas';

export function foreignServiceError(): Error {
  const error = new Error(
    `Something is answering at ${EXPRESS_SERVER_URL} but does not identify as this canvas server ` +
    `(a pre-1.1 canvas build or an unrelated service on the port). ` +
    `Upgrade/stop that service, or point EXPRESS_SERVER_URL elsewhere.`
  );
  (error as any).code = 'CANVAS_UNREACHABLE';
  return error;
}

// Revalidating identity gate in front of every /api request: mutations must
// not reach a foreign service squatting on the canvas port. The verification
// is cached only briefly (burst-coalescing TTL) so a long-lived MCP server
// re-checks identity after its verified canvas goes away — a service swapped
// onto the port is refused within seconds, while batch operations (align =
// many concurrent requests) share a single probe instead of stampeding
// /health. Note this is defense-in-depth against accidents, not a security
// boundary: local processes can always reach a loopback port directly.
const IDENTITY_TTL_MS = 3000;
let identityVerifiedAt = 0;
let identityProbe: Promise<void> | null = null;

export function markCanvasIdentityVerified(): void {
  identityVerifiedAt = Date.now();
}

async function assertCanvasIdentity(): Promise<void> {
  if (Date.now() - identityVerifiedAt < IDENTITY_TTL_MS) return;

  if (!identityProbe) {
    identityProbe = (async () => {
      try {
        let response: Response;
        try {
          response = await fetch(`${EXPRESS_SERVER_URL}/health`, { signal: AbortSignal.timeout(1500) });
        } catch (error) {
          // Fail CLOSED on timeout: a listener that accepts connections but
          // never answers /health could still be a foreign service that
          // would accept /api mutations.
          const name = (error as { name?: string })?.name;
          if (name === 'TimeoutError' || name === 'AbortError') {
            const timeoutError = new Error(
              `The service at ${EXPRESS_SERVER_URL} did not answer the /health identity probe within 1500ms — ` +
              `refusing to send it requests.`
            );
            (timeoutError as any).code = 'CANVAS_UNREACHABLE';
            throw timeoutError;
          }
          // Connection-level unreachable (refused/reset/DNS): canvas is down
          // or booting — let the actual request fail with its own error.
          // Deliberately not marked verified, so the next call re-probes.
          return;
        }

        // SOMETHING answered. Only a 200 with our identity payload may pass —
        // a 404 or an HTML page here is a foreign service, not a down canvas.
        let health: { service?: string } | null = null;
        try {
          health = await response.json() as { service?: string };
        } catch { /* non-JSON body: foreign */ }

        if (!response.ok || health?.service !== CANVAS_SERVICE_NAME) {
          throw foreignServiceError();
        }
        identityVerifiedAt = Date.now();
      } finally {
        identityProbe = null;
      }
    })();
  }

  return identityProbe;
}

export interface HealthStatus {
  status: string;
  /** The server's version (0.4.0 and later report it). */
  version?: string;
  timestamp: string;
  /** The canvas the counts below are of (0.7.0 and later). */
  canvas?: string;
  elements_count: number;
  websocket_clients: number;
  durable_state_enabled?: boolean;
  // Identity fields (v1.1+); `stop` requires both before signaling anything
  service?: string;
  pid?: number;
  // v2.1+: which image renderers this server can use right now
  renderers?: { node: boolean; browser: number };
}

// Tabs open on a canvas are counted per canvas, so that check passes its base; the identity and server probes use the server's.
export async function getHealth(timeoutMs = 2000, base: string = EXPRESS_SERVER_URL): Promise<HealthStatus> {
  const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) {
    throw new Error(`Health check failed: ${response.status}`);
  }
  return await response.json() as HealthStatus;
}

export async function isDurableCanvasStateEnabled(): Promise<boolean> {
  if (!ENABLE_CANVAS_SYNC) return false;
  try {
    const health = await getHealth();
    return health.service === CANVAS_SERVICE_NAME && health.durable_state_enabled === true;
  } catch {
    // Preserve the existing import failure path when the canvas is unavailable.
    // The subsequent element request will perform the normal identity check and
    // report that the batch was rejected rather than changing import semantics.
    return false;
  }
}

export async function getSyncStatus(): Promise<Record<string, unknown>> {
  return requestJson('/api/sync/status');
}
