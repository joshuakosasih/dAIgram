import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import { createServer, IncomingHttpHeaders, IncomingMessage } from 'http';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import logger from './utils/logger.js';
import type { Canvas } from './core/canvas.js';
import { CanvasRegistry } from './core/canvas-registry.js';
import { createCanvasRouter } from './core/canvas-routes.js';
import {
  generateId,
  EXCALIDRAW_ELEMENT_TYPES,
  ServerElement,
  ExcalidrawElementType,
  ExcalidrawFile,
  WebSocketMessage,
  ElementCreatedMessage,
  ElementUpdatedMessage,
  ElementDeletedMessage,
  BatchCreatedMessage,
  ElementsSyncedMessage,
  SyncStatusMessage,
  InitialElementsMessage,
  Snapshot,
  normalizeFontFamily
} from './types.js';
import { z } from 'zod';
import WebSocket from 'ws';
import { isMainModule } from './core/entry.js';
import { packageVersion } from './core/version.js';
import { prepareFeedback } from './core/feedback.js';
import { shapeLibrary } from './core/shape-library.js';
import { createCommentRouter } from './core/comments.js';
import { createAiRouter } from './ai/routes.js';
import { createMcpRouter } from './core/mcp-http.js';
import { withCanvas } from './core/canvas-client.js';
import { importScene } from './core/scene-io.js';
import { decodeSceneInput } from './core/scene-input.js';
import { routeArrowAround, spreadParallel } from './core/arrow-routing.js';
import { bindingsOf, followEnds, followShape, reconcileBindings } from './core/binding-integrity.js';
import { arrowEnds, estimatedTextSize } from './core/layout-check.js';
import { EXPRESS_SERVER_URL } from './core/config.js';
import { isTrustedRequest, parseAllowedOrigins } from './core/local-origin.js';
import { writePidFile, removePidFile } from './core/pidfile.js';
import { isReadOnly, readOnlyAllows, shownFiles, liveElements, viewerMessages } from './core/read-only.js';
import { applySceneChanges } from './core/scene-merge.js';
import { convertTextToLabel } from './core/normalize.js';
import { renderScene, RenderError, MAX_SCALE, maxDimension } from './core/render/index.js';
import { cleanWatermark, WATERMARK_MAX_LENGTH } from './core/watermark.js';
import { assertDataUrls, ImageSourceError } from './core/image-sources.js';
import { compareDiagrams } from './core/diagram-compare.js';
import { checkEvidence, summarizeEvidence } from './core/evidence.js';
import { findFrame, inFrame, listFrames } from './core/frames.js';
import { convertMermaid, MermaidInputError } from './core/render/excalidraw-node/mermaid.js';
import { parseMermaidConfig, describeConfigError } from './core/mermaid-config.js';
import {
  CanvasFileImmutabilityError,
  CanvasFileReferenceError,
  CanvasPersistenceError,
  acquireDurableStateLock,
  commitCanvasMutation,
  durableStateDirectory,
  durableStateEnabled,
  releaseDurableStateLock,
} from './core/canvas-persistence.js';
import type { DurableStateStatus } from './core/canvas-persistence.js';
import { tutorialScene } from './core/tutorial.js';

function mutationErrorStatus(error: unknown, fallback: number): number {
  if (error instanceof CanvasPersistenceError) return 500;
  if (error instanceof CanvasFileImmutabilityError ||
      error instanceof CanvasFileReferenceError) return 409;
  return fallback;
}

// Load environment variables
dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = createServer(app);
const allowedOrigins = parseAllowedOrigins(process.env.ALLOWED_ORIGINS);
const isTrusted = (headers: IncomingHttpHeaders): boolean => isTrustedRequest(headers, HOST, allowedOrigins);

const wss = new WebSocketServer({ server, verifyClient: ({ req }: { req: IncomingMessage }) => isTrusted(req.headers) });

// Case-insensitive like Express's own routing, or /API/... would skip the check.
const API_PATH = /^\/(?:c\/[^/?#]+\/)?(?:api|mcp)(?:[/?#]|$)/i;
app.use((req: Request, res: Response, next: NextFunction) => {
  if (!API_PATH.test(req.url) || isTrusted(req.headers)) return next();
  res.status(403).json({ success: false, error: 'Cross-site requests to the canvas API are refused' });
});

// /c/<id>/... addresses one canvas, with the rest of the path as usual; any other path is the main canvas.
const CANVAS_PATH = /^\/c\/([^/?#]+)(\/[^?#]*)?(\?.*)?$/i;

// A canvas whose saved state is damaged must fail its own requests, not the server.
function lookupCanvas(id: string): { canvas?: Canvas; failed?: boolean } {
  try {
    return { canvas: registry.get(id) };
  } catch (error) {
    logger.error(`Canvas "${id}" could not be loaded:`, error);
    return { failed: true };
  }
}

app.use((req: Request, res: Response, next: NextFunction) => {
  const match = CANVAS_PATH.exec(req.url);
  if (!match) {
    req.canvas = registry.main();
    return next();
  }
  const { canvas, failed } = lookupCanvas(match[1]!);
  if (failed) return res.status(500).json({ success: false, error: `Canvas "${match[1]}" could not be loaded` });
  if (!canvas) return res.status(404).json({ success: false, error: `Canvas "${match[1]}" not found` });
  req.canvas = canvas;
  req.url = `${match[2] ?? '/'}${match[3] ?? ''}`;
  next();
});

app.use(cors({ origin: allowedOrigins }));
app.use(express.json({ limit: '10mb' }));

// Serve static files from the build directory
const staticDir = path.join(__dirname, '../dist');
// No redirect to a trailing slash: /c/<id> is a page, not a directory.
app.use(express.static(staticDir, { redirect: false }));
// Also serve frontend assets
// Vite names these files by content hash, so a cached copy is never stale; without this every page load
// revalidates each of the ~170 chunks, a round trip apiece.
const HASHED_ASSET = /-[\w-]{8}\.(?:js|css|woff2)$/;
// Excalidraw's fonts keep their names across versions of the editor (Virgil-Regular.woff2), so a week rather than forever.
const FONTS_DIR = path.join(__dirname, '../dist/frontend/assets/fonts') + path.sep;
app.use(express.static(path.join(__dirname, '../dist/frontend'), {
  redirect: false,
  setHeaders: (res, file) => {
    if (file.startsWith(FONTS_DIR)) res.setHeader('Cache-Control', 'public, max-age=604800');
    else if (HASHED_ASSET.test(file)) res.setHeader('Cache-Control', 'max-age=31536000, immutable');
  }
}));
const registry = new CanvasRegistry(durableStateDirectory());

// Before every route, so that one added later is closed to a read-only request until it is listed.
app.use((req: Request, res: Response, next: NextFunction) => {
  if (!isReadOnly(req.headers) || readOnlyAllows(req.method, req.path)) return next();
  res.status(403).json({ success: false, error: 'This canvas is read-only' });
});

app.get('/api/mode', (req: Request, res: Response) => { res.json({ success: true, readOnly: isReadOnly(req.headers) }); });

// A read-only request is given what the scene shows; any other, everything the canvas holds.
const elementsFor = (canvas: Canvas, readOnly: boolean): ServerElement[] =>
  readOnly ? liveElements(canvas.elements.values()) : Array.from(canvas.elements.values());
const filesFor = (canvas: Canvas, readOnly: boolean): Record<string, ExcalidrawFile> =>
  readOnly ? shownFiles(canvas.elements.values(), canvas.files) : Object.fromEntries(canvas.files);

// Connected tabs, by the canvas they opened.
const clientsByCanvas = new Map<string, Set<WebSocket>>();
const clientsOf = (canvas: Canvas): Set<WebSocket> => {
  let clients = clientsByCanvas.get(canvas.id);
  if (!clients) clientsByCanvas.set(canvas.id, clients = new Set());
  return clients;
};
// Each with how much may wait for it unread: the scene it was first sent, which is still on its way, and the backlog limit.
const viewers = new WeakMap<WebSocket, number>();
// What a viewer has not read is held in memory, and anyone may be a viewer: past this it is cut off, and its page reconnects.
const VIEWER_BACKLOG_BYTES = 16 * 1024 * 1024;
// The tabs that can be asked for something: a read-only one can answer neither an export nor a viewport request.
const editorsOf = (canvas: Canvas): WebSocket[] => [...clientsOf(canvas)].filter(client => !viewers.has(client));

// In-memory canvas selection tracked across active tabs.
// The most recently active tab of a canvas wins; cleared when its tab closes.
interface TabSelection {
  selectedElementIds: string[];
  updatedAt: number;
}
const clientSelections = new Map<WebSocket, TabSelection>();

function getActiveSelection(canvas: Canvas): string[] {
  let latestTab: TabSelection | null = null;
  for (const ws of clientsOf(canvas)) {
    const sel = clientSelections.get(ws);
    if (!sel) continue;
    if (ws.readyState === WebSocket.OPEN) {
      if (!latestTab || sel.updatedAt > latestTab.updatedAt) {
        latestTab = sel;
      }
    } else {
      clientSelections.delete(ws);
    }
  }
  return latestTab ? latestTab.selectedElementIds : [];
}

// A tab that cannot be sent to is dropped, and the others are still served.
function sendEach(canvas: Canvas, tabs: WebSocket[], send: (client: WebSocket) => void): void {
  for (const client of tabs) {
    try {
      if (client.readyState === WebSocket.OPEN) send(client);
    } catch (err) {
      logger.warn('Failed to send to client, removing');
      clientsOf(canvas).delete(client);
    }
  }
}

function sendToViewers(canvas: Canvas, message: WebSocketMessage): void {
  let seen: string[] | undefined;
  sendEach(canvas, [...clientsOf(canvas)].filter(client => viewers.has(client)), client => {
    if (client.bufferedAmount > viewers.get(client)!) return client.terminate();
    seen ??= viewerMessages(message, canvas.elements, canvas.files).map(m => JSON.stringify(m));
    seen.forEach(m => client.send(m));
  });
}

// Broadcast to the tabs open on one canvas
function broadcast(canvas: Canvas, message: WebSocketMessage): void {
  const data = JSON.stringify(message);
  sendEach(canvas, editorsOf(canvas), client => client.send(data));
  sendToViewers(canvas, message);
}

function normalizeLineBreakMarkup(text: string): string {
  return text
    .replace(/<\s*b\s*r\s*\/?\s*>/gi, '\n')
    .replace(/\n{3,}/g, '\n\n');
}

function prepareFileWrites(canvas: Canvas, fileList: unknown[]): ExcalidrawFile[] {
  const durable = durableStateEnabled();
  // Every entry, also one that is skipped below: the request is broadcast to the tabs as it came.
  assertDataUrls(fileList);

  // Preserve the pre-persistence endpoint exactly when durability is disabled:
  // valid entries overwrite in request order, omitted metadata uses the same
  // truthy defaults, and an existing file contributes no implicit defaults.
  if (!durable) {
    const prepared: ExcalidrawFile[] = [];
    for (const value of fileList) {
      if (value === null || typeof value !== 'object') continue;
      const candidate = value as Partial<ExcalidrawFile>;
      if (!candidate.id || !candidate.dataURL) continue;
      prepared.push({
        id: candidate.id,
        dataURL: candidate.dataURL,
        mimeType: candidate.mimeType || 'image/png',
        created: candidate.created || Date.now(),
      });
    }
    return prepared;
  }

  const prepared = new Map<string, ExcalidrawFile>();

  for (const value of fileList) {
    if (value === null || typeof value !== 'object') continue;
    const candidate = value as Partial<ExcalidrawFile>;
    if (typeof candidate.id !== 'string' || candidate.id.length === 0 ||
        typeof candidate.dataURL !== 'string' || candidate.dataURL.length === 0) {
      continue;
    }

    const previous = prepared.get(candidate.id) ?? canvas.files.get(candidate.id);
    const mimeType = typeof candidate.mimeType === 'string' && candidate.mimeType.length > 0
      ? candidate.mimeType
      : previous?.mimeType ?? 'image/png';

    if (previous) {
      if (previous.dataURL !== candidate.dataURL || previous.mimeType !== mimeType) {
        throw new CanvasFileImmutabilityError(candidate.id);
      }
      prepared.set(candidate.id, previous);
      continue;
    }

    prepared.set(candidate.id, {
      id: candidate.id,
      dataURL: candidate.dataURL,
      mimeType,
      // Preserve the original in-memory endpoint's overwrite behavior:
      // an omitted/zero timestamp is replaced with the current time. Durable
      // retries of an existing immutable id returned above keep prior metadata.
      created: typeof candidate.created === 'number' && Number.isFinite(candidate.created) && candidate.created > 0
        ? candidate.created
        : Date.now(),
    });
  }

  return [...prepared.values()];
}

// WebSocket connection handling
wss.on('connection', (ws: WebSocket, request: IncomingMessage) => {
  const match = CANVAS_PATH.exec(request.url ?? '/');
  const { canvas, failed } = match ? lookupCanvas(match[1]!) : { canvas: registry.main(), failed: false };
  if (failed) {
    ws.close(1011, 'Canvas could not be loaded');
    return;
  }
  if (!canvas) {
    ws.close(4404, 'Canvas not found');
    return;
  }
  const clients = clientsOf(canvas);
  clients.add(ws);
  const viewer = isReadOnly(request.headers);
  logger.info('New WebSocket connection established');

  // Send current elements to new client
  const filesObj = filesFor(canvas, viewer);
  const initialMessage: InitialElementsMessage & { files?: Record<string, ExcalidrawFile> } = {
    type: 'initial_elements',
    epoch: epochOf(canvas),
    elements: elementsFor(canvas, viewer),
    ...(Object.keys(filesObj).length > 0 ? { files: filesObj } : {})
  };
  const initial = JSON.stringify(initialMessage);
  if (viewer) viewers.set(ws, VIEWER_BACKLOG_BYTES + Buffer.byteLength(initial));
  ws.send(initial);

  // Send sync status to new client
  const syncMessage: SyncStatusMessage = {
    type: 'sync_status',
    elementCount: canvas.elements.size,
    timestamp: new Date().toISOString()
  };
  ws.send(JSON.stringify(syncMessage));

  ws.on('message', (raw: WebSocket.Data) => {
    if (viewer) return;
    try {
      const msg = JSON.parse(raw.toString());
      if (msg && msg.type === 'selection_updated' && Array.isArray(msg.selectedElementIds)) {
        clientSelections.set(ws, {
          selectedElementIds: msg.selectedElementIds.filter((id: unknown) => typeof id === 'string'),
          updatedAt: Date.now()
        });
      }
    } catch {
      // Ignore malformed client frames
    }
  });

  ws.on('close', () => {
    clients.delete(ws);
    clientSelections.delete(ws);
    logger.info('WebSocket connection closed');
  });

  ws.on('error', (error) => {
    logger.error('WebSocket error:', error);
    clients.delete(ws);
    clientSelections.delete(ws);
  });
});

// Schema validation
const CreateElementSchema = z.object({
  id: z.string().optional(), // Allow passing ID for MCP sync
  type: z.enum(Object.values(EXCALIDRAW_ELEMENT_TYPES) as [ExcalidrawElementType, ...ExcalidrawElementType[]]),
  x: z.number(),
  y: z.number(),
  width: z.number().optional(),
  height: z.number().optional(),
  backgroundColor: z.string().optional(),
  strokeColor: z.string().optional(),
  strokeWidth: z.number().optional(),
  strokeStyle: z.string().optional(),
  roughness: z.number().optional(),
  opacity: z.number().optional(),
  text: z.string().optional(),
  label: z.object({
    text: z.string(),
    strokeColor: z.string().optional(),
    verticalAlign: z.enum(['top', 'middle', 'bottom']).optional(),
    textAlign: z.enum(['left', 'center', 'right']).optional()
  }).optional(),
  fontSize: z.number().optional(),
  fontFamily: z.union([z.string(), z.number()]).optional(),
  // Bound-text back-pointer — without it, zod strips containerId on import
  // and re-imported bound labels detach from their containers
  containerId: z.string().nullable().optional(),
  // Excalidraw identity fields — preserve through import so re-exported
  // scenes keep their stacking order, roughness seeds, and timestamps, and
  // no-op import→export cycles stay byte-stable
  index: z.string().nullable().optional(),
  seed: z.number().optional(),
  versionNonce: z.number().optional(),
  updated: z.number().optional(),
  groupIds: z.array(z.string()).optional(),
  locked: z.boolean().optional(),
  roundness: z.object({ type: z.number(), value: z.number().optional() }).nullable().optional(),
  fillStyle: z.string().optional(),
  // Arrow-specific properties
  points: z.any().optional(),
  start: z.object({ id: z.string() }).optional(),
  end: z.object({ id: z.string() }).optional(),
  startArrowhead: z.string().nullable().optional(),
  endArrowhead: z.string().nullable().optional(),
  elbowed: z.boolean().optional(),
  // Arrow binding properties (preserved for Excalidraw frontend)
  startBinding: z.object({
    elementId: z.string(),
    focus: z.number().optional(),
    gap: z.number().optional(),
    fixedPoint: z.tuple([z.number(), z.number()]).nullable().optional(),
    mode: z.string().optional(),
  }).nullable().optional(),
  endBinding: z.object({
    elementId: z.string(),
    focus: z.number().optional(),
    gap: z.number().optional(),
    fixedPoint: z.tuple([z.number(), z.number()]).nullable().optional(),
    mode: z.string().optional(),
  }).nullable().optional(),
  boundElements: z.array(z.object({
    id: z.string(),
    type: z.enum(['arrow', 'text']),
  })).nullable().optional(),
  // Image-specific properties
  fileId: z.string().optional(),
  status: z.string().optional(),
  scale: z.tuple([z.number(), z.number()]).optional(),
}).passthrough();

const UpdateElementSchema = z.object({
  id: z.string(),
  fixedSegments: z.array(z.object({ index: z.number(), start: z.tuple([z.number(), z.number()]), end: z.tuple([z.number(), z.number()]) })).nullable().optional(),
  type: z.enum(Object.values(EXCALIDRAW_ELEMENT_TYPES) as [ExcalidrawElementType, ...ExcalidrawElementType[]]).optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  backgroundColor: z.string().optional(),
  strokeColor: z.string().optional(),
  strokeWidth: z.number().optional(),
  strokeStyle: z.string().optional(),
  roughness: z.number().optional(),
  opacity: z.number().optional(),
  text: z.string().optional(),
  originalText: z.string().optional(),
  label: z.object({
    text: z.string(),
    strokeColor: z.string().optional(),
    verticalAlign: z.enum(['top', 'middle', 'bottom']).optional(),
    textAlign: z.enum(['left', 'center', 'right']).optional()
  }).optional(),
  fontSize: z.number().optional(),
  fontFamily: z.union([z.string(), z.number()]).optional(),
  // Bound-text back-pointer — without it, zod strips containerId on import
  // and re-imported bound labels detach from their containers
  containerId: z.string().nullable().optional(),
  // Excalidraw identity fields — preserve through import so re-exported
  // scenes keep their stacking order, roughness seeds, and timestamps, and
  // no-op import→export cycles stay byte-stable
  index: z.string().nullable().optional(),
  seed: z.number().optional(),
  versionNonce: z.number().optional(),
  updated: z.number().optional(),
  groupIds: z.array(z.string()).optional(),
  locked: z.boolean().optional(),
  roundness: z.object({ type: z.number(), value: z.number().optional() }).nullable().optional(),
  fillStyle: z.string().optional(),
  points: z.array(z.union([
    z.tuple([z.number(), z.number()]),
    z.object({ x: z.number(), y: z.number() })
  ])).optional(),
  start: z.object({ id: z.string() }).optional(),
  end: z.object({ id: z.string() }).optional(),
  startArrowhead: z.string().nullable().optional(),
  endArrowhead: z.string().nullable().optional(),
  elbowed: z.boolean().optional(),
  // Arrow binding properties (preserved for Excalidraw frontend)
  startBinding: z.object({
    elementId: z.string(),
    focus: z.number().optional(),
    gap: z.number().optional(),
    fixedPoint: z.tuple([z.number(), z.number()]).nullable().optional(),
    mode: z.string().optional(),
  }).nullable().optional(),
  endBinding: z.object({
    elementId: z.string(),
    focus: z.number().optional(),
    gap: z.number().optional(),
    fixedPoint: z.tuple([z.number(), z.number()]).nullable().optional(),
    mode: z.string().optional(),
  }).nullable().optional(),
  boundElements: z.array(z.object({
    id: z.string(),
    type: z.enum(['arrow', 'text']),
  })).nullable().optional(),
  // Image-specific properties
  fileId: z.string().optional(),
  status: z.string().optional(),
  scale: z.tuple([z.number(), z.number()]).optional(),
}).passthrough();

// API Routes

// The shapes for the editor's Library panel: Excalidraw has no cylinder, cloud or person of its own.
app.get('/api/shapes/library', (_req: Request, res: Response) => {
  res.json({ libraryItems: shapeLibrary() });
});

// Get current canvas selection
app.get('/api/selection', (req: Request, res: Response) => {
  const selectedElementIds = getActiveSelection(req.canvas);
  res.json({
    success: true,
    selectedElementIds,
    count: selectedElementIds.length
  });
});

// Get all elements
app.get('/api/elements', (req: Request, res: Response) => {
  const canvas = req.canvas;
  try {
    const elementsArray = elementsFor(canvas, isReadOnly(req.headers));
    res.json({
      success: true,
      elements: elementsArray,
      epoch: epochOf(canvas),
      count: elementsArray.length
    });
  } catch (error) {
    logger.error('Error fetching elements:', error);
    res.status(500).json({
      success: false,
      error: (error as Error).message
    });
  }
});

// Create new element
app.post('/api/elements', (req: Request, res: Response) => {
  const canvas = req.canvas;
  try {
    const params = CreateElementSchema.parse(req.body);
    logger.info('Creating element via API', { type: params.type });

    // Prioritize passed ID (for MCP sync), otherwise generate new ID
    const id = params.id || generateId();
    const element = withLabelFont(convertTextToLabel({
      id,
      ...params,
      fontFamily: normalizeFontFamily(params.fontFamily),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      version: 1
    }));

    // Resolve arrow bindings against existing elements
    if (element.type === 'arrow' || element.type === 'line') {
      resolveArrowBindings(canvas, [element]);
    }

    commitCanvasMutation(canvas, () => canvas.elements.set(id, element));

    // Broadcast to all connected clients
    const message: ElementCreatedMessage = {
      type: 'element_created',
      element: element
    };
    broadcast(canvas, message);

    res.json({
      success: true,
      element: element
    });
  } catch (error) {
    logger.error('Error creating element:', error);
    res.status(mutationErrorStatus(error, 400)).json({
      success: false,
      error: (error as Error).message
    });
  }
});

// Update element
app.put('/api/elements/:id', (req: Request, res: Response) => {
  const canvas = req.canvas;
  try {
    const { id } = req.params;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const updates = UpdateElementSchema.parse({ id, ...body });

    if (!id) {
      return res.status(400).json({
        success: false,
        error: 'Element ID is required'
      });
    }

    const existingElement = canvas.elements.get(id);
    if (!existingElement) {
      return res.status(404).json({
        success: false,
        error: `Element with ID ${id} not found`
      });
    }

    // Only a text element draws `text`: on anything else it is the label.
    const relabel = updates.text !== undefined && updates.label === undefined && (updates.type ?? existingElement.type) !== EXCALIDRAW_ELEMENT_TYPES.TEXT;

    const updatedElement = withLabelFont({
      ...existingElement,
      ...updates,
      ...(relabel ? { text: undefined, label: { ...existingElement.label, text: updates.text! } } : {}),
      fontFamily: updates.fontFamily !== undefined ? normalizeFontFamily(updates.fontFamily) : existingElement.fontFamily,
      updatedAt: new Date().toISOString(),
      version: (existingElement.version || 0) + 1
    });

    // Replaced whole, except what the diagram is read by: `intent`, `evidence` and `description` change only when named, and null removes one.
    if (updates.customData) {
      const { intent, evidence, description } = existingElement.customData ?? {};
      const next: Record<string, unknown> = { intent, evidence, description, ...(updates.customData as Record<string, unknown>) };
      for (const key of ['intent', 'evidence', 'description']) if (next[key] == null) delete next[key];
      updatedElement.customData = next;
    }

    // Keep Excalidraw text source in sync when clients update text via REST.
    // If originalText lags behind text, rendered wrapping/position can drift.
    const hasTextUpdate = Object.prototype.hasOwnProperty.call(body, 'text');
    const hasOriginalTextUpdate = Object.prototype.hasOwnProperty.call(body, 'originalText');
    if (updatedElement.type === EXCALIDRAW_ELEMENT_TYPES.TEXT && hasTextUpdate && !hasOriginalTextUpdate) {
      const incomingText = updates.text ?? '';
      const existingText = typeof existingElement.text === 'string' ? existingElement.text : '';
      const existingOriginalText = typeof existingElement.originalText === 'string'
        ? existingElement.originalText
        : '';
      const existingOriginalHasBr = /<\s*b\s*r\s*\/?\s*>/i.test(existingOriginalText);
      const normalizedExistingText = normalizeLineBreakMarkup(existingText);
      const normalizedExistingOriginalText = normalizeLineBreakMarkup(existingOriginalText);

      // Handle common cleanup flow: caller normalizes the rendered text value.
      // In this case, prefer normalized originalText so words aren't split by stale wraps.
      if (existingOriginalHasBr && incomingText === normalizedExistingText && normalizedExistingOriginalText) {
        updatedElement.text = normalizedExistingOriginalText;
        updatedElement.originalText = normalizedExistingOriginalText;
      } else {
        updatedElement.originalText = incomingText;
      }
      // The size kept is that of the old text: a label in a shape loses it, so the checker wraps it to the shape; a free text gets an estimate.
      if (updatedElement.text !== existingElement.text && !['width', 'height'].some(key => Object.prototype.hasOwnProperty.call(body, key))) {
        if (updatedElement.containerId) { delete updatedElement.width; delete updatedElement.height; }
        else {
          // A text kept to a width wraps to it, so only its height follows the text.
          const fixed = (updatedElement as { autoResize?: boolean }).autoResize === false && updatedElement.width ? updatedElement.width : undefined;
          const size = estimatedTextSize(String(updatedElement.text ?? ''), Number(updatedElement.fontSize ?? 20), fixed);
          Object.assign(updatedElement, fixed ? { height: size.height } : size);
        }
      }
    }

    // Moving/resizing a shape must drag its bound arrows along. Keep the
    // element update and every in-place arrow reroute in one durable mutation.
    const geometryChanged = ['x', 'y', 'width', 'height']
      .some(key => Object.prototype.hasOwnProperty.call(body, key));
    const retargeted = updatedElement.type === 'arrow' || updatedElement.type === 'line';
    if (retargeted) followEnds(updatedElement, body);
    const reconciled: ServerElement[] = [];
    const reroutedArrows = commitCanvasMutation(canvas, () => {
      canvas.elements.set(id, updatedElement);
      // An arrow moved to another shape is in that shape's boundElements, and out of the old one's, in this same update.
      // resolveArrowBindings reads `start` and `end`, which an arrow the browser saved does not have, only bindings.
      if (retargeted && ['elbowed', 'start', 'end'].some(key => Object.prototype.hasOwnProperty.call(body, key))) {
        const [startId, endId] = arrowEnds(updatedElement);
        if (startId) (updatedElement as any).start ??= { id: startId };
        if (endId) (updatedElement as any).end ??= { id: endId };
        resolveArrowBindings(canvas, [updatedElement]);
      }
      if (retargeted) {
        for (const e of reconcileBindings(canvas.elements, new Set([id, ...bindingsOf(existingElement), ...bindingsOf(updatedElement)])).filter(e => e.id !== id)) {
          Object.assign(e, { updatedAt: updatedElement.updatedAt, version: (e.version || 0) + 1 });
          reconciled.push(e);
        }
      }
      return geometryChanged && updatedElement.type !== 'arrow' && updatedElement.type !== 'line'
        ? rerouteBoundArrows(canvas, existingElement, updatedElement)
        : [];
    });

    // Publish only after the complete mutation has been checkpointed.
    const message: ElementUpdatedMessage = {
      type: 'element_updated',
      element: updatedElement
    };
    broadcast(canvas, message);
    for (const arrow of [...reroutedArrows, ...reconciled]) {
      broadcast(canvas, { type: 'element_updated', element: arrow } as ElementUpdatedMessage);
    }

    res.json({
      success: true,
      element: updatedElement
    });
  } catch (error) {
    logger.error('Error updating element:', error);
    res.status(mutationErrorStatus(error, 400)).json({
      success: false,
      error: (error as Error).message
    });
  }
});

// Counts the clears and replacements of a canvas, so that changes made before one are not applied after it.
const epochs = new WeakMap<Canvas, number>();
const epochOf = (canvas: Canvas): number => epochs.get(canvas) ?? 0;
const nextEpoch = (canvas: Canvas): void => { epochs.set(canvas, epochOf(canvas) + 1); };

// A clear or replace cannot be undone, so the scene it discards is kept as a snapshot first. Call inside commitCanvasMutation.
const SAFETY_COPIES = 3;
const SAFETY_PREFIX = 'auto-';
function keepSafetyCopy(canvas: Canvas): void {
  if (canvas.elements.size === 0) return;
  const createdAt = new Date().toISOString();
  const name = `${SAFETY_PREFIX}${createdAt.replace(/[:.]/g, '-')}`;
  canvas.snapshots.set(name, { name, elements: structuredClone(Array.from(canvas.elements.values())), createdAt });
  const kept = Array.from(canvas.snapshots.values()).filter(s => s.name.startsWith(SAFETY_PREFIX)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  kept.slice(SAFETY_COPIES).forEach(s => canvas.snapshots.delete(s.name));
}

// Clear all elements (must be before /:id route)
app.delete('/api/elements/clear', (req: Request, res: Response) => {
  const canvas = req.canvas;
  try {
    const count = canvas.elements.size;
    commitCanvasMutation(canvas, () => { keepSafetyCopy(canvas); canvas.elements.clear(); });
    nextEpoch(canvas);

    broadcast(canvas, {
      type: 'canvas_cleared',
      epoch: epochOf(canvas),
      timestamp: new Date().toISOString()
    });

    logger.info(`Canvas cleared: ${count} elements removed`);

    res.json({
      success: true,
      message: `Cleared ${count} elements`,
      count
    });
  } catch (error) {
    logger.error('Error clearing canvas:', error);
    res.status(mutationErrorStatus(error, 500)).json({
      success: false,
      error: (error as Error).message
    });
  }
});

// Delete element
app.delete('/api/elements/:id', (req: Request, res: Response) => {
  const canvas = req.canvas;
  try {
    const { id } = req.params;

    if (!id) {
      return res.status(400).json({
        success: false,
        error: 'Element ID is required'
      });
    }

    if (!canvas.elements.has(id)) {
      return res.status(404).json({
        success: false,
        error: `Element with ID ${id} not found`
      });
    }

    commitCanvasMutation(canvas, () => canvas.elements.delete(id));

    // Broadcast to all connected clients
    const message: ElementDeletedMessage = {
      type: 'element_deleted',
      elementId: id!
    };
    broadcast(canvas, message);

    res.json({
      success: true,
      message: `Element ${id} deleted successfully`
    });
  } catch (error) {
    logger.error('Error deleting element:', error);
    res.status(mutationErrorStatus(error, 500)).json({
      success: false,
      error: (error as Error).message
    });
  }
});

// Query elements with filters
app.get('/api/elements/search', (req: Request, res: Response) => {
  const canvas = req.canvas;
  try {
    const { type, x_min, x_max, y_min, y_max, ...filters } = req.query;
    let results = Array.from(canvas.elements.values());

    // Filter by type if specified
    if (type && typeof type === 'string') {
      results = results.filter(element => element.type === type);
    }

    // Filter by bounding box if specified
    if (x_min !== undefined || x_max !== undefined || y_min !== undefined || y_max !== undefined) {
      const xMin = x_min !== undefined ? Number(x_min) : -Infinity;
      const xMax = x_max !== undefined ? Number(x_max) : Infinity;
      const yMin = y_min !== undefined ? Number(y_min) : -Infinity;
      const yMax = y_max !== undefined ? Number(y_max) : Infinity;

      results = results.filter(el =>
        el.x >= xMin &&
        el.x <= xMax &&
        el.y >= yMin &&
        el.y <= yMax
      );
    }

    // Apply additional exact-match filters
    if (Object.keys(filters).length > 0) {
      results = results.filter(element => {
        return Object.entries(filters).every(([key, value]) => {
          return (element as any)[key] === value;
        });
      });
    }

    res.json({
      success: true,
      elements: results,
      count: results.length
    });
  } catch (error) {
    logger.error('Error querying elements:', error);
    res.status(500).json({
      success: false,
      error: (error as Error).message
    });
  }
});

// Get element by ID
app.get('/api/elements/:id', (req: Request, res: Response) => {
  const canvas = req.canvas;
  try {
    const { id } = req.params;

    if (!id) {
      return res.status(400).json({
        success: false,
        error: 'Element ID is required'
      });
    }

    const element = canvas.elements.get(id);

    if (!element) {
      return res.status(404).json({
        success: false,
        error: `Element with ID ${id} not found`
      });
    }

    res.json({
      success: true,
      element: element
    });
  } catch (error) {
    logger.error('Error fetching element:', error);
    res.status(500).json({
      success: false,
      error: (error as Error).message
    });
  }
});

// Helper: compute edge point for an element given a direction toward a target
function computeEdgePoint(
  el: ServerElement,
  targetCenterX: number,
  targetCenterY: number
): { x: number; y: number } {
  const cx = el.x + (el.width || 0) / 2;
  const cy = el.y + (el.height || 0) / 2;
  const dx = targetCenterX - cx;
  const dy = targetCenterY - cy;

  if (el.type === 'diamond') {
    // Diamond edge: use diamond geometry (rotated square)
    const hw = (el.width || 0) / 2;
    const hh = (el.height || 0) / 2;
    if (dx === 0 && dy === 0) return { x: cx, y: cy + hh };
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);
    // Scale factor to reach diamond edge
    const scale = (absDx / hw + absDy / hh) > 0
      ? 1 / (absDx / hw + absDy / hh)
      : 1;
    return { x: cx + dx * scale, y: cy + dy * scale };
  }

  if (el.type === 'ellipse') {
    // Ellipse edge: parametric intersection
    const a = (el.width || 0) / 2;
    const b = (el.height || 0) / 2;
    if (dx === 0 && dy === 0) return { x: cx, y: cy + b };
    const angle = Math.atan2(dy, dx);
    return { x: cx + a * Math.cos(angle), y: cy + b * Math.sin(angle) };
  }

  // Rectangle: find intersection with edges
  const hw = (el.width || 0) / 2;
  const hh = (el.height || 0) / 2;
  if (dx === 0 && dy === 0) return { x: cx, y: cy + hh };
  const angle = Math.atan2(dy, dx);
  const tanA = Math.tan(angle);
  // Check if ray intersects top/bottom edge or left/right edge
  if (Math.abs(tanA * hw) <= hh) {
    // Intersects left or right edge
    const signX = dx >= 0 ? 1 : -1;
    return { x: cx + signX * hw, y: cy + signX * hw * tanA };
  } else {
    // Intersects top or bottom edge
    const signY = dy >= 0 ? 1 : -1;
    return { x: cx + signY * hh / tanA, y: cy + signY * hh };
  }
}

// A label does not inherit its shape's font (it renders at the default size and family), so it carries a copy.
function withLabelFont(element: ServerElement): ServerElement {
  if (!element.label) return element;
  return {
    ...element,
    label: {
      ...element.label,
      ...(element.fontSize === undefined ? {} : { fontSize: element.fontSize }),
      ...(element.fontFamily === undefined ? {} : { fontFamily: element.fontFamily })
    }
  };
}

// Helper: resolve arrow bindings in a batch
function resolveArrowBindings(canvas: Canvas, batchElements: ServerElement[], includeExisting = true): void {
  const elementMap = new Map<string, ServerElement>();
  batchElements.forEach(el => elementMap.set(el.id, el));

  // Also check existing elements for cross-batch references
  if (includeExisting) {
    canvas.elements.forEach((el, id) => {
      if (!elementMap.has(id)) elementMap.set(id, el);
    });
  }

  const routed: ServerElement[] = [];
  for (const el of batchElements) {
    if (el.type !== 'arrow' && el.type !== 'line') continue;
    const startRef = (el as any).start as { id: string } | undefined;
    const endRef = (el as any).end as { id: string } | undefined;

    if (!startRef && !endRef) continue;

    const startEl = startRef ? elementMap.get(startRef.id) : undefined;
    const endEl = endRef ? elementMap.get(endRef.id) : undefined;

    // An elbow arrow between two shapes runs at right angles round whatever else is in the way.
    if ((el as any).elbowed === true && startEl && endEl && routeArrowAround(el, startEl, endEl, elementMap.values())) { routed.push(el); continue; }

    // Calculate arrow path from edge to edge
    const startCenter = startEl
      ? { x: startEl.x + (startEl.width || 0) / 2, y: startEl.y + (startEl.height || 0) / 2 }
      : { x: el.x, y: el.y };
    const endCenter = endEl
      ? { x: endEl.x + (endEl.width || 0) / 2, y: endEl.y + (endEl.height || 0) / 2 }
      : { x: el.x + 100, y: el.y };

    const GAP = 8;
    const startPt = startEl
      ? computeEdgePoint(startEl, endCenter.x, endCenter.y)
      : startCenter;
    const endPt = endEl
      ? computeEdgePoint(endEl, startCenter.x, startCenter.y)
      : endCenter;

    // Apply gap: move start point slightly away from source, end point slightly away from target
    const startDx = endPt.x - startPt.x;
    const startDy = endPt.y - startPt.y;
    const startDist = Math.sqrt(startDx * startDx + startDy * startDy) || 1;
    const endDx = startPt.x - endPt.x;
    const endDy = startPt.y - endPt.y;
    const endDist = Math.sqrt(endDx * endDx + endDy * endDy) || 1;

    const finalStart = {
      x: startPt.x + (startDx / startDist) * GAP,
      y: startPt.y + (startDy / startDist) * GAP
    };
    const finalEnd = {
      x: endPt.x + (endDx / endDist) * GAP,
      y: endPt.y + (endDy / endDist) * GAP
    };

    // Set arrow position and points
    el.x = finalStart.x;
    el.y = finalStart.y;
    el.points = [[0, 0], [finalEnd.x - finalStart.x, finalEnd.y - finalStart.y]];

    // Do NOT delete `start` and `end` here.
    // Excalidraw's frontend `convertToExcalidrawElements` method looks for these exact properties
    // to calculate mathematically sound `startBinding`, `endBinding`, `focus`, `gap`, and `boundElements`.
  }
  spreadParallel(routed, elementMap);
}

// After a shape's geometry changes, every arrow joined to it follows: one with `start` and `end` is rebuilt from them, and one
// a browser saved, which has only bindings, has its joined end moved. An elbow one between two shapes is routed again.
// Returns the arrows that changed.
function rerouteBoundArrows(canvas: Canvas, before: ServerElement, after: ServerElement): ServerElement[] {
  const rerouted: ServerElement[] = [];
  canvas.elements.forEach(el => {
    if (el.type !== 'arrow' && el.type !== 'line') return;
    const arrow = el as any;
    if (arrow.start || arrow.end) {
      if (arrow.start?.id !== after.id && arrow.end?.id !== after.id) return;
      resolveArrowBindings(canvas, [el]);
    } else {
      // An update that leaves the shape where it was must not redraw a route made by hand.
      const stayed = (['x', 'y', 'width', 'height'] as const).every(key => before[key] === after[key]);
      if (stayed || !bindingsOf(el).includes(after.id)) return;
      const [start, end] = [arrow.startBinding?.elementId, arrow.endBinding?.elementId].map((id: string | undefined) => (id ? canvas.elements.get(id) : undefined));
      // Routing afresh would drop pinned segments, so a pinned arrow only has its end moved.
      const routed = arrow.elbowed && !arrow.fixedSegments?.length && start && end && routeArrowAround(el, start, end, canvas.elements.values());
      if (!routed && !followShape(el, before, after)) return;
    }
    el.updatedAt = new Date().toISOString();
    el.version = (el.version || 0) + 1;
    rerouted.push(el);
  });
  return rerouted;
}

// Batch create elements
app.post('/api/elements/batch', (req: Request, res: Response) => {
  const canvas = req.canvas;
  try {
    const { elements: elementsToCreate, replace = false } = req.body ?? {};

    if (!Array.isArray(elementsToCreate)) {
      return res.status(400).json({
        success: false,
        error: 'Expected an array of elements'
      });
    }
    if (typeof replace !== 'boolean') {
      return res.status(400).json({
        success: false,
        error: 'replace must be a boolean'
      });
    }

    const createdElements: ServerElement[] = [];

    elementsToCreate.forEach(elementData => {
      const params = CreateElementSchema.parse(elementData);
      // Prioritize passed ID (for MCP sync), otherwise generate new ID
      const id = params.id || generateId();
      const element = withLabelFont(convertTextToLabel({
        id,
        ...params,
        fontFamily: normalizeFontFamily(params.fontFamily),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        version: 1
      }));

      createdElements.push(element);
    });

    // Fully prepare the batch before mutating storage. Replacement imports do
    // not resolve bindings against elements that are about to be discarded.
    resolveArrowBindings(canvas, createdElements, !replace);

    const replacedCount = replace ? canvas.elements.size : 0;
    commitCanvasMutation(canvas, () => {
      if (replace) { keepSafetyCopy(canvas); canvas.elements.clear(); }
      createdElements.forEach(el => canvas.elements.set(el.id, el));
    });

    // Publish only after clear + replacement have reached one checkpoint.
    if (replace) {
      nextEpoch(canvas);
      broadcast(canvas, {
        type: 'canvas_cleared',
        epoch: epochOf(canvas),
        timestamp: new Date().toISOString()
      });
      logger.info(`Canvas replaced: ${replacedCount} existing elements removed`);
    }

    // Broadcast to all connected clients
    const message: BatchCreatedMessage = {
      type: 'elements_batch_created',
      elements: createdElements
    };
    broadcast(canvas, message);

    res.json({
      success: true,
      elements: createdElements,
      count: createdElements.length
    });
  } catch (error) {
    logger.error('Error batch creating elements:', error);
    res.status(mutationErrorStatus(error, 400)).json({
      success: false,
      error: (error as Error).message
    });
  }
});

// Routes arrows at right angles round the other shapes (and marks them elbowed), for a layout that has changed since
// they were drawn. Each arrow's ends are the shapes it starts and ends on, by `start`/`end` or by its bindings.
app.post('/api/elements/route', (req: Request, res: Response) => {
  const canvas = req.canvas;
  const ids: string[] | undefined = req.body?.ids;
  const trunk = req.body?.trunk === true;
  if (ids !== undefined && (!Array.isArray(ids) || !ids.every(id => typeof id === 'string'))) {
    return res.status(400).json({ success: false, error: 'ids must be a list of element ids' });
  }
  const arrows = ids
    ? [...new Set(ids)].map(id => canvas.elements.get(id)).filter((e): e is ServerElement => !!e)
    : Array.from(canvas.elements.values()).filter(e => e.type === 'arrow' && (e as any).elbowed === true);
  const missing = (ids ?? []).filter(id => !canvas.elements.has(id));
  if (missing.length) return res.status(404).json({ success: false, error: `Not found: ${missing.join(', ')}` });

  const routed: ServerElement[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];
  // A search can take tens of milliseconds and nothing else runs meanwhile, so one call routes a bounded number.
  const MAX_ROUTES = 200;
  arrows.slice(MAX_ROUTES).forEach(arrow => skipped.push({ id: arrow.id, reason: `over ${MAX_ROUTES} arrows in one call; call again with these ids` }));
  commitCanvasMutation(canvas, () => {
    for (const arrow of arrows.slice(0, MAX_ROUTES)) {
      const ends = [(arrow as any).start?.id ?? (arrow as any).startBinding?.elementId, (arrow as any).end?.id ?? (arrow as any).endBinding?.elementId];
      const [start, end] = ends.map(id => (id ? canvas.elements.get(id) : undefined));
      if (arrow.type !== 'arrow') skipped.push({ id: arrow.id, reason: 'not an arrow' });
      else if (!start || !end) skipped.push({ id: arrow.id, reason: 'it does not start and end on shapes' });
      else if (!routeArrowAround(arrow, start, end, canvas.elements.values())) skipped.push({ id: arrow.id, reason: 'no route found; left as it was' });
      else {
        const { trunk: _was, ...customData } = (arrow.customData ?? {}) as Record<string, unknown>;
        Object.assign(arrow, { elbowed: true, customData: trunk ? { ...customData, trunk: true } : customData, updatedAt: new Date().toISOString(), version: (arrow.version || 0) + 1 });
        routed.push(arrow);
      }
    }
    spreadParallel(routed, canvas.elements);
  });
  for (const arrow of routed) broadcast(canvas, { type: 'element_updated', element: arrow } as ElementUpdatedMessage);
  res.json({ success: true, routed: routed.map(a => a.id), skipped });
});

// Tells the open canvas pages to select these elements, so a change made from outside shows where it landed.
app.post('/api/elements/select', (req: Request, res: Response) => {
  const canvas = req.canvas;
  const { ids } = req.body ?? {};
  if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string')) {
    return res.status(400).json({ success: false, error: 'ids must be a list of element ids' });
  }
  const known = ids.filter(id => canvas.elements.has(id));
  broadcast(canvas, { type: 'select_elements', ids: known });
  res.json({ success: true, count: known.length });
});

// Stacking order is the order of the scene, so sending elements to the back or front rebuilds it. A text label goes with
// its container, and the elements keep their order among themselves.
app.post('/api/elements/order', (req: Request, res: Response) => {
  const canvas = req.canvas;
  const { ids, to } = req.body ?? {};
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every(id => typeof id === 'string')) {
    return res.status(400).json({ success: false, error: 'ids must be a non-empty list of element ids' });
  }
  if (to !== 'back' && to !== 'front') return res.status(400).json({ success: false, error: 'to must be back or front' });
  const missing = ids.filter(id => !canvas.elements.has(id));
  if (missing.length) return res.status(404).json({ success: false, error: `Not found: ${missing.join(', ')}` });

  const moving = new Set<string>(ids);
  const all = Array.from(canvas.elements.values());
  for (const element of all) if (element.type === 'text' && element.containerId && moving.has(element.containerId)) moving.add(element.id);
  const picked = all.filter(element => moving.has(element.id));
  const rest = all.filter(element => !moving.has(element.id));
  const ordered = to === 'back' ? [...picked, ...rest] : [...rest, ...picked];
  commitCanvasMutation(canvas, () => {
    canvas.elements.clear();
    ordered.forEach(element => canvas.elements.set(element.id, element));
  });
  // Not a clear and a batch: a tab would drop its unsaved edits on the clear.
  broadcast(canvas, { type: 'elements_synced', epoch: epochOf(canvas), elements: ordered, deletedIds: [], order: ordered.map(e => e.id) } satisfies ElementsSyncedMessage);
  res.json({ success: true, count: picked.length });
});

// Convert a Mermaid diagram to Excalidraw elements. Conversion runs here in
// Node (no browser tab needed); the result is merged into the scene and pushed
// to any connected tabs as ordinary element/file messages.
app.post('/api/elements/from-mermaid', async (req: Request, res: Response) => {
  const canvas = req.canvas;
  try {
    const { mermaidDiagram, config } = req.body ?? {};

    if (!mermaidDiagram || typeof mermaidDiagram !== 'string') {
      return res.status(400).json({
        success: false,
        error: 'Mermaid diagram definition is required'
      });
    }
    let parsedConfig;
    try {
      parsedConfig = parseMermaidConfig(config);
    } catch (error) {
      return res.status(400).json({
        success: false,
        error: `Invalid config: ${describeConfigError(error)}`
      });
    }

    logger.info('Received Mermaid conversion request', {
      diagramLength: mermaidDiagram.length,
      hasConfig: !!config
    });

    let converted;
    try {
      converted = await convertMermaid(mermaidDiagram, { config: parsedConfig.config });
    } catch (error) {
      if (error instanceof MermaidInputError) {
        logger.warn('Mermaid conversion rejected the diagram:', error.message);
        return res.status(400).json({
          success: false,
          error: `Mermaid conversion failed: ${error.message}`
        });
      }
      // Not the caller's fault: the renderer bundle or DOM shim failed.
      logger.error('Mermaid conversion failed internally:', error);
      return res.status(500).json({
        success: false,
        error: `Mermaid conversion failed: ${(error as Error).message}`
      });
    }
    if (converted.elements.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Mermaid diagram produced no elements'
      });
    }

    const now = new Date().toISOString();
    const createdElements: ServerElement[] = converted.elements.map(element => ({
      ...element,
      createdAt: now,
      updatedAt: now,
      version: 1
    } as ServerElement));
    const fileList = Object.values(converted.files);
    const preparedFiles = prepareFileWrites(canvas, fileList);

    commitCanvasMutation(canvas, () => {
      preparedFiles.forEach(file => canvas.files.set(file.id, file));
      createdElements.forEach(el => canvas.elements.set(el.id, el));
    });

    // Files first so image elements find their data when they arrive.
    if (preparedFiles.length > 0) broadcast(canvas, { type: 'files_added', files: preparedFiles });
    const message: BatchCreatedMessage = {
      type: 'elements_batch_created',
      elements: createdElements
    };
    broadcast(canvas, message);

    res.json({
      success: true,
      count: createdElements.length,
      elementIds: createdElements.map(el => el.id),
      fileCount: preparedFiles.length,
      ...(parsedConfig.warnings.length > 0 ? { warnings: parsedConfig.warnings } : {}),
      message: `Converted Mermaid diagram into ${createdElements.length} element${createdElements.length === 1 ? '' : 's'}.`
    });
  } catch (error) {
    logger.error('Error processing Mermaid diagram:', error);
    res.status(mutationErrorStatus(error, 400)).json({
      success: false,
      error: (error as Error).message
    });
  }
});

// Import a scene file sent as the body: an embedded-scene PNG (image/png), or scene JSON. ?mode=replace swaps the canvas's
// elements for the file's; the default adds them.
app.post('/api/import', express.raw({ type: ['image/png', 'application/octet-stream', 'text/plain'], limit: '20mb' }), async (req: Request, res: Response) => {
  const mode = req.query.mode === 'replace' ? 'replace' : 'merge';
  try {
    if (req.query.mode !== undefined && req.query.mode !== 'replace' && req.query.mode !== 'merge') throw new Error('mode must be replace or merge');
    const body = req.body as unknown;
    if (Buffer.isBuffer(body) ? body.length === 0 : !body || typeof body !== 'object') throw new Error('Send a scene file as the request body: an embedded-scene PNG (Content-Type: image/png) or scene JSON');
    const data = decodeSceneInput(Buffer.isBuffer(body) ? body : JSON.stringify(body));
    const result = await withCanvas(req.canvas.id, () => importScene({ data, mode }));
    res.json({ success: true, imported: result.count, files: result.fileCount, mode: result.mode, ...(result.origin ? { origin: result.origin } : {}) });
  } catch (error) {
    res.status(400).json({ success: false, error: (error as Error).message });
  }
});

// Two forms. `changes` is what an editor page sends: only what it changed, merged element by element, so pages do not
// undo each other or the API. `elements` replaces the whole scene, for scripts.
app.post('/api/elements/sync', (req: Request, res: Response) => {
  const canvas = req.canvas;
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { elements: replacement, changes, from, timestamp } = body;

    // Validate input data
    const isElement = (e: any): boolean => !!e && typeof e.id === 'string' && !!e.id && typeof e.type === 'string';
    if (changes !== undefined) {
      if (!Array.isArray(changes?.upserts) || !changes.upserts.every((u: any) => isElement(u?.element)) ||
          !Array.isArray(changes.deletes) || !changes.deletes.every((d: any) => typeof d?.id === 'string') ||
          (changes.order !== undefined && !Array.isArray(changes.order))) {
        return res.status(400).json({ success: false, error: 'Expected changes to be { upserts: [{ element, base? }], deletes: [{ id, base }], order? }' });
      }
    } else if (!Array.isArray(replacement)) {
      return res.status(400).json({
        success: false,
        error: 'Expected elements to be an array'
      });
    }

    const received: number = changes ? changes.upserts.length + changes.deletes.length : replacement.length;
    logger.info(`Sync request received: ${received} ${changes ? 'changes' : 'elements'}`, { timestamp });

    if (changes?.epoch !== undefined && changes.epoch !== epochOf(canvas)) {
      return res.status(409).json({ success: false, error: 'The canvas was cleared or replaced since these changes were made', epoch: epochOf(canvas) });
    }

    // Record element count before sync
    const beforeCount = canvas.elements.size;
    // Add server metadata
    const stamp = (element: any): ServerElement => ({
      ...element,
      syncedAt: new Date().toISOString(),
      source: 'frontend_sync',
      syncTimestamp: timestamp
    });
    let touched: string[] = [];

    commitCanvasMutation(canvas, () => {
      let next: ServerElement[];
      if (changes) {
        const stamped = { ...changes, upserts: changes.upserts.map((u: any) => ({ ...u, element: stamp(u.element) })) };
        ({ elements: next, touched } = applySceneChanges<ServerElement>(canvas.elements, stamped));
      } else {
        next = replacement.map((element: any) => ({ ...stamp(element), id: element.id || generateId(), version: 1 }));
        touched = [...canvas.elements.keys(), ...next.map(e => e.id)];
      }
      if (next.length === 0) keepSafetyCopy(canvas);
      canvas.elements.clear();
      next.forEach(element => canvas.elements.set(element.id, element));
    });

    if (!changes) nextEpoch(canvas);

    logger.info(`Sync completed: ${beforeCount} elements before, ${canvas.elements.size} after`);

    // 3. Tell every tab what these elements are now; the one that sent them knows its answer by `from`.
    const ids = [...new Set(touched)];
    broadcast(canvas, {
      type: 'elements_synced',
      epoch: epochOf(canvas),
      from,
      elements: ids.flatMap(id => canvas.elements.get(id) ?? []),
      deletedIds: ids.filter(id => !canvas.elements.has(id)),
      order: [...canvas.elements.keys()],
      count: canvas.elements.size,
      timestamp: new Date().toISOString(),
      source: 'manual_sync'
    } satisfies ElementsSyncedMessage);

    // 4. Return sync results
    res.json({
      success: true,
      message: `Successfully synced ${received} ${changes ? 'changes' : 'elements'}`,
      count: received,
      syncedAt: new Date().toISOString(),
      beforeCount,
      afterCount: canvas.elements.size
    });

  } catch (error) {
    logger.error('Sync error:', error);
    res.status(mutationErrorStatus(error, 500)).json({
      success: false,
      error: (error as Error).message,
      details: 'Internal server error during sync operation'
    });
  }
});

// ─── Files API (for image elements) ───────────────────────────
// GET all files
app.get('/api/files', (req: Request, res: Response) => {
  const canvas = req.canvas;
  const filesObj = filesFor(canvas, isReadOnly(req.headers));
  res.json({ files: filesObj });
});

// POST add/update files (batch)
app.post('/api/files', (req: Request, res: Response) => {
  const canvas = req.canvas;
  try {
    const body = req.body;
    // Keep the existing endpoint's accepted wrapper/array shapes and count
    // behavior. Durable mode adds publication guarantees without redefining
    // the memory-only request contract.
    const fileList = (Array.isArray(body) ? body : (body?.files || [])) as unknown[];
    const preparedFiles = prepareFileWrites(canvas, fileList);

    commitCanvasMutation(canvas, () => {
      preparedFiles.forEach(file => canvas.files.set(file.id, file));
    });
    // Broadcast only after every referenced blob and the checkpoint are durable.
    broadcast(canvas, { type: 'files_added', files: fileList });
    res.json({ success: true, count: fileList.length });
  } catch (error) {
    logger.error('Error storing canvas files:', error);
    if (!durableStateEnabled() && !(error instanceof ImageSourceError)) throw error;
    res.status(mutationErrorStatus(error, 400)).json({
      success: false,
      error: (error as Error).message
    });
  }
});

// DELETE a file
app.delete('/api/files/:id', (req: Request, res: Response) => {
  const canvas = req.canvas;
  try {
    const id = req.params.id as string;
    if (!canvas.files.has(id)) {
      return res.status(404).json({ success: false, error: `File with ID ${id} not found` });
    }
    commitCanvasMutation(canvas, () => canvas.files.delete(id));
    broadcast(canvas, { type: 'file_deleted', fileId: id });
    res.json({ success: true });
  } catch (error) {
    logger.error('Error deleting canvas file:', error);
    res.status(mutationErrorStatus(error, 500)).json({
      success: false,
      error: (error as Error).message
    });
  }
});

// Image export: request (MCP -> Express -> WebSocket -> Frontend)
interface PendingExport {
  canvasId: string;
  resolve: (data: { format: string; data: string }) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
  collectionTimeout: ReturnType<typeof setTimeout> | null;
  bestResult: { format: string; data: string } | null;
}
const pendingExports = new Map<string, PendingExport>();

const exportImageSchema = z.object({
  format: z.enum(['png', 'svg']),
  background: z.boolean().optional(),
  renderer: z.enum(['auto', 'node', 'browser']).optional(),
  dark: z.boolean().optional(),
  scale: z.number().min(1).max(MAX_SCALE).optional(),
  padding: z.number().min(0).optional(),
  elementIds: z.array(z.string()).min(1).optional(),
  frameId: z.string().optional(),
  embedScene: z.boolean().default(false),
  embedFonts: z.boolean().optional(),
  watermark: z.string().max(WATERMARK_MAX_LENGTH).optional()
});
type ExportImageBody = z.infer<typeof exportImageSchema>;

const NO_BROWSER_TAB_ERROR = 'No frontend client connected. Open the canvas in a browser first.';

// Ask the open browser tab(s) to render — Excalidraw's own exporter in a real
// browser. Slower (re-sync + 3 s collection window) and needs a tab, but it
// is the reference rendering, so it stays available as renderer:'browser'.
function exportViaBrowserTab(canvas: Canvas, options: ExportImageBody): Promise<{ format: string; data: string }> {
  const { format, background, renderer: _renderer, ...rest } = options;
  const requestId = generateId();

  const exportPromise = new Promise<{ format: string; data: string }>((resolve, reject) => {
    const timeout = setTimeout(() => {
      const pending = pendingExports.get(requestId);
      pendingExports.delete(requestId);
      // If we collected any result during the window, use it
      if (pending?.bestResult) {
        resolve(pending.bestResult);
      } else {
        reject(new Error('Export timed out after 30 seconds'));
      }
    }, 30000);

    pendingExports.set(requestId, { canvasId: canvas.id, resolve, reject, timeout, collectionTimeout: null, bestResult: null });
  });

  // Re-broadcast current elements so all connected clients (including stale ones)
  // sync to the canonical server state before exporting
  const filesObj: Record<string, ExcalidrawFile> = {};
  canvas.files.forEach((f, id) => { filesObj[id] = f; });
  broadcast(canvas, {
    type: 'initial_elements',
    epoch: epochOf(canvas),
    elements: Array.from(canvas.elements.values()),
    forExport: true,
    ...(canvas.files.size > 0 ? { files: filesObj } : {})
  } as InitialElementsMessage & { files?: Record<string, ExcalidrawFile> });

  // Give browsers time to process the reload before requesting export
  setTimeout(() => {
    broadcast(canvas, {
      type: 'export_image_request',
      requestId,
      format,
      background: background ?? true,
      options: { background, ...rest, maxDimension: maxDimension() }
    });
  }, 800);

  return exportPromise;
}

app.post('/api/export/image', async (req: Request, res: Response) => {
  const canvas = req.canvas;
  const parsed = exportImageSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.join('.');
    return res.status(400).json({
      success: false,
      error: where === 'format'
        ? 'format must be "png" or "svg"'
        : `${where ? `${where}: ` : ''}${issue?.message ?? 'invalid request'}`
    });
  }
  // A viewer's picture is drawn here, never by someone's tab, and at the default padding: any other can make it any size.
  // Nor may a viewer change or drop the watermark.
  const options: ExportImageBody = isReadOnly(req.headers) ? { ...parsed.data, renderer: 'node', padding: undefined, watermark: undefined } : parsed.data;
  const watermark = cleanWatermark(options.watermark ?? process.env.DAIGRAM_WATERMARK);
  if (options.embedScene && options.format !== 'png') {
    return res.status(400).json({ success: false, error: 'embedScene is only supported for PNG exports' });
  }
  const renderer = options.renderer ?? 'auto';

  const respondBrowser = async () => {
    if (editorsOf(canvas).length === 0) {
      return res.status(503).json({ success: false, error: NO_BROWSER_TAB_ERROR });
    }
    // The tab draws the watermark onto the finished PNG, which would drop the scene Excalidraw put in it.
    if (watermark && options.embedScene) {
      return res.status(400).json({ success: false, error: 'The browser renderer cannot embed the scene in a watermarked PNG: use renderer "node"' });
    }
    try {
      const result = await exportViaBrowserTab(canvas, { ...options, watermark });
      res.json({ success: true, format: result.format, data: result.data, renderer: 'browser' });
    } catch (error) {
      res.status(500).json({ success: false, error: (error as Error).message });
    }
  };

  if (renderer === 'browser') return respondBrowser();

  try {
    const { renderer: _renderer, ...renderOptions } = options;
    const elements = elementsFor(canvas, isReadOnly(req.headers));
    const scene = { elements, files: Object.fromEntries(canvas.files), origin: { canvas: canvas.uid } };
    const result = await renderScene(scene, renderOptions);
    res.json({
      success: true,
      format: result.format,
      data: result.data,
      renderer: 'node',
      width: result.width,
      height: result.height,
      ...(result.warnings.length > 0 ? { warnings: result.warnings } : {})
    });
  } catch (error) {
    if (error instanceof RenderError) {
      return res.status(error.status).json({ success: false, error: error.message });
    }
    logger.error('Headless image export failed:', error);
    if (renderer === 'auto' && editorsOf(canvas).length > 0) {
      // The reference renderer is available; use it rather than fail
      logger.warn('Falling back to the browser tab for this export');
      return respondBrowser();
    }
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

// What a picture gets when the request does not say. A viewer cannot change it.
app.get('/api/export/options', (req: Request, res: Response) => {
  res.json({ success: true, watermark: cleanWatermark(process.env.DAIGRAM_WATERMARK), fixed: isReadOnly(req.headers) });
});

// Image export: result (Frontend -> Express -> MCP)
app.post('/api/export/image/result', (req: Request, res: Response) => {
  const canvas = req.canvas;
  try {
    const { requestId, format, data, error } = req.body;

    if (!requestId) {
      return res.status(400).json({
        success: false,
        error: 'requestId is required'
      });
    }

    const pending = pendingExports.get(requestId);
    if (!pending || pending.canvasId !== canvas.id) {
      // Already resolved by another client, or expired — ignore silently
      return res.json({ success: true });
    }

    if (error) {
      // Don't reject on error — another WebSocket client may still succeed.
      logger.warn(`Export error from one client (requestId=${requestId}): ${error}`);
      return res.json({ success: true });
    }

    // Keep the largest response (most complete canvas state wins)
    if (!pending.bestResult || data.length > pending.bestResult.data.length) {
      pending.bestResult = { format, data };
    }

    // Start a short collection window on the first response, then resolve with best
    if (!pending.collectionTimeout) {
      pending.collectionTimeout = setTimeout(() => {
        const p = pendingExports.get(requestId);
        if (p?.bestResult) {
          clearTimeout(p.timeout);
          pendingExports.delete(requestId);
          p.resolve(p.bestResult);
        }
      }, 3000);
    }

    res.json({ success: true });
  } catch (error) {
    logger.error('Error processing export result:', error);
    res.status(500).json({
      success: false,
      error: (error as Error).message
    });
  }
});

// Viewport control: request (MCP -> Express -> WebSocket -> Frontend)
interface PendingViewport {
  canvasId: string;
  resolve: (data: { success: boolean; message: string }) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}
const pendingViewports = new Map<string, PendingViewport>();

const viewportRequestSchema = z.object({
  scrollToContent: z.boolean().optional(),
  scrollToElementIds: z.array(z.string().min(1)).min(1).optional(),
  viewportZoomFactor: z.number().positive().max(1).optional(),
  scrollToElementId: z.string().min(1).optional(),
  zoom: z.number().min(0.1).max(10).optional(),
  offsetX: z.number().optional(),
  offsetY: z.number().optional()
}).superRefine((params, ctx) => {
  const modes = [
    params.scrollToContent === true,
    params.scrollToElementIds !== undefined,
    params.scrollToElementId !== undefined,
    params.zoom !== undefined || params.offsetX !== undefined || params.offsetY !== undefined
  ].filter(Boolean).length;

  if (modes !== 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Specify exactly one viewport mode: scrollToContent, scrollToElementIds, scrollToElementId, or manual zoom/offset'
    });
  }
  if (params.viewportZoomFactor !== undefined &&
      params.scrollToContent !== true &&
      params.scrollToElementIds === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['viewportZoomFactor'],
      message: 'viewportZoomFactor requires scrollToContent or scrollToElementIds'
    });
  }
});

app.post('/api/viewport', (req: Request, res: Response) => {
  const canvas = req.canvas;
  try {
    const {
      scrollToContent,
      scrollToElementIds,
      scrollToElementId,
      viewportZoomFactor,
      zoom,
      offsetX,
      offsetY
    } = viewportRequestSchema.parse(req.body);

    if (editorsOf(canvas).length === 0) {
      return res.status(503).json({
        success: false,
        error: 'No frontend client connected. Open the canvas in a browser first.'
      });
    }

    const requestId = generateId();

    const viewportPromise = new Promise<{ success: boolean; message: string }>((resolve, reject) => {
      const timeout = setTimeout(() => {
        pendingViewports.delete(requestId);
        reject(new Error('Viewport request timed out after 10 seconds'));
      }, 10000);

      pendingViewports.set(requestId, { canvasId: canvas.id, resolve, reject, timeout });
    });

    broadcast(canvas, {
      type: 'set_viewport',
      requestId,
      scrollToContent,
      scrollToElementIds,
      scrollToElementId,
      viewportZoomFactor,
      zoom,
      offsetX,
      offsetY
    });

    viewportPromise
      .then(result => {
        res.json(result);
      })
      .catch(error => {
        res.status(500).json({
          success: false,
          error: (error as Error).message
        });
      });
  } catch (error) {
    logger.error('Error initiating viewport change:', error);
    res.status(error instanceof z.ZodError ? 400 : 500).json({
      success: false,
      error: error instanceof z.ZodError
        ? error.issues.map(issue => issue.message).join('; ')
        : (error as Error).message
    });
  }
});

// Viewport control: result (Frontend -> Express -> MCP)
app.post('/api/viewport/result', (req: Request, res: Response) => {
  try {
    const { requestId, success, message, error } = req.body;

    if (!requestId) {
      return res.status(400).json({
        success: false,
        error: 'requestId is required'
      });
    }

    const pending = pendingViewports.get(requestId);
    if (!pending || pending.canvasId !== req.canvas.id) {
      return res.json({ success: true });
    }

    if (error || success === false) {
      clearTimeout(pending.timeout);
      pendingViewports.delete(requestId);
      pending.reject(new Error(error || message || 'Viewport update failed'));
      return res.json({ success: true });
    }

    clearTimeout(pending.timeout);
    pendingViewports.delete(requestId);
    pending.resolve({ success: true, message: message || 'Viewport updated' });

    res.json({ success: true });
  } catch (error) {
    logger.error('Error processing viewport result:', error);
    res.status(500).json({
      success: false,
      error: (error as Error).message
    });
  }
});

app.use('/api/comments', createCommentRouter(broadcast));
const aiRouter = createAiRouter({ canvases: () => registry.list() });
app.use('/api/canvases', createCanvasRouter(registry, removed => {
  aiRouter.abortCanvas(removed.id);
  clientsOf(removed).forEach(client => client.close(4410, 'Canvas deleted'));
  clientsByCanvas.delete(removed.id);
}));
app.use('/api/ai', aiRouter);
app.use('/mcp', createMcpRouter());
// A host in front of the canvas may answer this itself with links for the signed-in user.
app.get('/api/nav', (_req: Request, res: Response) => { res.json({ success: true, links: [] }); });

// Snapshots: save
app.post('/api/snapshots', (req: Request, res: Response) => {
  const canvas = req.canvas;
  try {
    const { name } = req.body;

    if (!name || typeof name !== 'string') {
      return res.status(400).json({
        success: false,
        error: 'Snapshot name is required'
      });
    }

    if (name.startsWith(SAFETY_PREFIX)) {
      return res.status(400).json({
        success: false,
        error: `Snapshot names starting with "${SAFETY_PREFIX}" are reserved for the copies kept before a clear`
      });
    }

    const snapshot: Snapshot = {
      name,
      // Snapshots are historical values, not aliases to live mutable elements.
      // Bound-arrow rerouting mutates arrow objects in place. structuredClone
      // is available across the supported Node.js >=20 runtime range.
      elements: structuredClone(Array.from(canvas.elements.values())),
      createdAt: new Date().toISOString()
    };

    commitCanvasMutation(canvas, () => canvas.snapshots.set(name, snapshot));
    logger.info(`Snapshot saved: "${name}" with ${snapshot.elements.length} elements`);

    res.json({
      success: true,
      name,
      elementCount: snapshot.elements.length,
      createdAt: snapshot.createdAt
    });
  } catch (error) {
    logger.error('Error saving snapshot:', error);
    res.status(mutationErrorStatus(error, 500)).json({
      success: false,
      error: (error as Error).message
    });
  }
});

// A scene to compare: a snapshot by name, or elements the caller holds.
const sceneRefSchema = z.union([z.string().min(1), z.array(z.object({ id: z.string(), type: z.string() }).passthrough()).max(10_000)]);
const compareSchema = z.object({ before: sceneRefSchema, after: sceneRefSchema.optional(), pictures: z.boolean().optional(), focus: z.boolean().optional(), around: z.number().int().min(0).max(10).optional(), frame: z.string().optional() });

// What changed between two diagrams; `after` is the canvas as it is when not given.
app.post('/api/compare', async (req: Request, res: Response) => {
  const canvas = req.canvas;
  const parsed = compareSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const error = parsed.error.issues.some(issue => issue.path[0] === 'around')
      ? '"around" is a whole number from 0 to 10'
      : 'give "before" (and optionally "after"): a snapshot name or a list of elements';
    return res.status(400).json({ success: false, error });
  }
  const { before, after = Array.from(canvas.elements.values()), pictures, focus, around, frame } = parsed.data;
  const sceneOf = (ref: string | object[]): ServerElement[] | undefined => (typeof ref === 'string' ? canvas.snapshots.get(ref)?.elements : ref as ServerElement[]);
  const [was, is] = [sceneOf(before), sceneOf(after)];
  if (!was || !is) return res.status(404).json({ success: false, error: `Snapshot "${String(was ? after : before)}" not found` });
  let [left, right] = [was, is];
  if (frame !== undefined) {
    // Only what is on the frame, in each scene; a scene without it has nothing there.
    const onFrame = (scene: ServerElement[]): ServerElement[] | undefined => {
      const frames = listFrames(scene);
      if (!frames.some(f => f.id === frame || f.name.toLowerCase() === frame.toLowerCase())) return undefined;
      const found = findFrame(frames, frame);
      return scene.filter(e => inFrame(e, found));
    };
    try {
      const [before, after] = [onFrame(was), onFrame(is)];
      if (!before && !after) return res.status(404).json({ success: false, error: `No frame "${frame}"` });
      [left, right] = [before ?? [], after ?? []];
    } catch (error) {
      return res.status(400).json({ success: false, error: (error as Error).message });
    }
  }
  try {
    const { comparison, scenes } = compareDiagrams(left, right, { focus, around });
    if (!pictures) return res.json({ success: true, ...comparison });
    const draw = async (elements: ServerElement[]) => (await renderScene({ elements, files: Object.fromEntries(canvas.files) }, { format: 'png', scale: 2 })).data;
    res.json({ success: true, ...comparison, pictures: { before: await draw(scenes.before), after: await draw(scenes.after) } });
  } catch (error) {
    if (error instanceof RenderError) return res.status(error.status).json({ success: false, error: error.message });
    logger.error('Comparing diagrams failed:', error);
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

const evidenceCheckSchema = z.object({ files: z.record(z.string(), z.string()), frame: z.string().optional() });

// The evidence check for a caller that holds the files itself: nothing is read from this machine's disk.
app.post('/api/evidence/check', (req: Request, res: Response) => {
  const parsed = evidenceCheckSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ success: false, error: 'give "files": the text of each file the evidence names, by its path' });
  const { files, frame } = parsed.data;
  let elements = Array.from(req.canvas.elements.values());
  if (frame !== undefined) {
    try {
      const found = findFrame(listFrames(elements), frame);
      elements = elements.filter(e => inFrame(e, found));
    } catch (error) {
      return res.status(404).json({ success: false, error: (error as Error).message });
    }
  }
  const byPath = new Map(Object.entries(files).map(([file, text]) => [path.posix.normalize(file), text]));
  res.json({ success: true, ...summarizeEvidence(checkEvidence(elements, file => byPath.get(path.posix.normalize(file)))) });
});

// Snapshots: list
app.get('/api/snapshots', (req: Request, res: Response) => {
  const canvas = req.canvas;
  try {
    const list = Array.from(canvas.snapshots.values()).map(s => ({
      name: s.name,
      elementCount: s.elements.length,
      createdAt: s.createdAt
    }));

    res.json({
      success: true,
      snapshots: list,
      count: list.length
    });
  } catch (error) {
    logger.error('Error listing snapshots:', error);
    res.status(500).json({
      success: false,
      error: (error as Error).message
    });
  }
});

// Snapshots: get by name
app.get('/api/snapshots/:name', (req: Request, res: Response) => {
  const canvas = req.canvas;
  try {
    const { name } = req.params;
    const snapshot = canvas.snapshots.get(name!);

    if (!snapshot) {
      return res.status(404).json({
        success: false,
        error: `Snapshot "${name}" not found`
      });
    }

    res.json({
      success: true,
      snapshot
    });
  } catch (error) {
    logger.error('Error fetching snapshot:', error);
    res.status(500).json({
      success: false,
      error: (error as Error).message
    });
  }
});

// Serve the frontend
app.get('/', (req: Request, res: Response) => {
  const htmlFile = path.join(__dirname, '../dist/frontend/index.html');
  res.sendFile(htmlFile, (err) => {
    if (err) {
      logger.error('Error serving frontend:', err);
      res.status(404).send('Frontend not found. Please run "npm run build" first.');
    }
  });
});

// Where the page opens the source of evidence: a URL with {file}, {start}, {end} and {commit}. A host in front of the server
// can answer this route itself, per canvas.
app.get('/api/evidence', (_req: Request, res: Response) => {
  res.json({ urlTemplate: process.env.DAIGRAM_EVIDENCE_URL || null });
});

const healthOf = (canvas: Canvas) => ({
  status: 'healthy',
  version: packageVersion(),
  timestamp: new Date().toISOString(),
  canvas: canvas.id,
  elements_count: canvas.elements.size,
  websocket_clients: clientsOf(canvas).size,
  // Image renderers available right now: headless (always, in-process) and
  // the number of browser tabs that can render on request
  renderers: { node: true, browser: editorsOf(canvas).length },
  ...(durableStateEnabled() ? { durable_state_enabled: true } : {}),
  // Identity for `stop`: it must only ever signal a process that both
  // identifies as this service AND self-reports its pid — never a pid
  // from a stale pidfile or an unrelated app squatting on the port.
  service: 'daigram-canvas',
  pid: process.pid
});

// Health check endpoint
app.get('/health', (req: Request, res: Response) => {
  res.json(healthOf(req.canvas));
});

// A GitHub issue takes 65,536 characters; this leaves room for the diagnostics.
const MAX_FEEDBACK_CHARS = 60_000;

// The page's Feedback form. This only writes the report up (see core/feedback.ts). The person reads it and sends it from their browser:
// by the GitHub link, or with Send, which POSTs it to DAIGRAM_FEEDBACK_URL when that is set.
app.post('/api/feedback', async (req: Request, res: Response) => {
  const { text, title, diagnostics } = (req.body ?? {}) as { text?: unknown; title?: unknown; diagnostics?: unknown };
  if (typeof text !== 'string' || !text.trim()) return res.status(400).json({ success: false, error: 'Write the feedback first' });
  if (text.length > MAX_FEEDBACK_CHARS) return res.status(413).json({ success: false, error: `Feedback is limited to ${MAX_FEEDBACK_CHARS} characters` });
  try {
    const result = await prepareFeedback(text, typeof title === 'string' ? title : undefined, {
      diagnose: diagnostics !== false,
      source: { health: healthOf(req.canvas), browser: req.get('user-agent') }
    });
    res.json({ success: true, ...result, sendUrl: process.env.DAIGRAM_FEEDBACK_URL || undefined });
  } catch (error) {
    logger.error('Preparing feedback failed:', error);
    res.status(500).json({ success: false, error: (error as Error).message });
  }
});

// Sync status endpoint
app.get('/api/sync/status', (req: Request, res: Response) => {
  const canvas = req.canvas;
  res.json({
    success: true,
    elementCount: canvas.elements.size,
    ...(durableStateEnabled() ? { durableStateEnabled: true } : {}),
    timestamp: new Date().toISOString(),
    memoryUsage: {
      heapUsed: Math.round(process.memoryUsage().heapUsed / 1024 / 1024), // MB
      heapTotal: Math.round(process.memoryUsage().heapTotal / 1024 / 1024), // MB
    },
    websocketClients: clientsOf(req.canvas).size
  });
});

// Error handling middleware
app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
  if ((err as { type?: string }).type === 'entity.too.large') return res.status(413).json({ success: false, error: 'The request body is over the 10 MB limit' });
  logger.error('Unhandled error:', err);
  res.status(500).json({
    success: false,
    error: 'Internal server error'
  });
});

// Start server
const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '127.0.0.1';
const LOOPBACK_GUARD_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '::']);
const LOOPBACK_ADDRESSES = ['127.0.0.1', '::1'];

function formatHostForUrl(host: string): string {
  return host.includes(':') ? `[${host}]` : host;
}

function canConnect(host: string, port: number): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false;
    const socket = net.createConnection({ host, port });

    const finish = (isOpen: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(isOpen);
    };

    socket.setTimeout(250);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function findExistingLoopbackListener(port: number): Promise<string | null> {
  for (const host of LOOPBACK_ADDRESSES) {
    if (await canConnect(host, port)) {
      return host;
    }
  }
  return null;
}

function releaseDurableStateLockSafely(): void {
  try {
    releaseDurableStateLock();
  } catch (error) {
    logger.error('Failed to release canvas data-directory lock:', error);
  }
}

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    const address = (error as NodeJS.ErrnoException & { address?: string }).address || HOST;
    logger.error(`Canvas server port ${PORT} is already in use on ${formatHostForUrl(address)}.`);
  } else if (error.code === 'EACCES') {
    logger.error(`Canvas server cannot bind ${formatHostForUrl(HOST)}:${PORT}: permission denied.`);
  } else {
    logger.error('Failed to start canvas server:', error);
  }
  releaseDurableStateLockSafely();
  process.exit(1);
});

// A first start gets a canvas that teaches the editor, built from its own parts. It is made once: a deleted one stays deleted.
async function seedTutorial(canvas: Canvas): Promise<void> {
  const now = new Date().toISOString();
  const { elements, comments } = await tutorialScene(now);
  const created = elements.map(data => {
    const params = CreateElementSchema.parse(data);
    return withLabelFont({ id: params.id || generateId(), ...params, fontFamily: normalizeFontFamily(params.fontFamily), createdAt: now, updatedAt: now, version: 1 });
  });
  resolveArrowBindings(canvas, created, false);
  commitCanvasMutation(canvas, () => {
    created.forEach(el => canvas.elements.set(el.id, el));
    comments.forEach(comment => canvas.comments.set(comment.id, comment));
  });
}

async function startServer(): Promise<void> {
  acquireDurableStateLock();
  let durableState: DurableStateStatus;
  try {
    const first = process.env.DAIGRAM_TUTORIAL !== 'off' && registry.isFresh();
    durableState = registry.openMain();
    if (first) {
      // A tutorial that could not be made is not a reason for the server not to start.
      try { await seedTutorial(registry.create('Tutorial')); } catch (error) { logger.warn(`The tutorial canvas could not be made: ${(error as Error).message}`); }
    }
  } catch (error) {
    releaseDurableStateLockSafely();
    throw error;
  }

  if (durableState.loaded) {
    logger.info('Loaded durable canvas state', {
      elements: durableState.elements,
      files: durableState.files,
      snapshots: durableState.snapshots
    });
  } else if (durableState.enabled) {
    logger.info('Durable canvas state enabled; starting without an existing checkpoint');
  }

  if (LOOPBACK_GUARD_HOSTS.has(HOST)) {
    const existingHost = await findExistingLoopbackListener(PORT);
    if (existingHost) {
      logger.error(
        `Refusing to start canvas server on ${formatHostForUrl(HOST)}:${PORT}: ` +
        `${formatHostForUrl(existingHost)}:${PORT} is already listening. ` +
        'This prevents duplicate IPv4/IPv6 canvas servers from splitting state.'
      );
      releaseDurableStateLockSafely();
      process.exit(1);
    }
  }

  // The pidfile identifies the listening process for CLI lifecycle commands.
  // The data-directory lock independently protects durable-state ownership.
  let ownsPidFile = false;

  server.listen(PORT, HOST, () => {
    const hostForUrl = formatHostForUrl(HOST);
    logger.info(`POC server running on http://${hostForUrl}:${PORT}`);
    logger.info(`WebSocket server running on ws://${hostForUrl}:${PORT}`);

    // Written only after listen succeeds so stale files can't shadow a
    // server that never came up; lets `daigram stop` find us.
    writePidFile(PORT, process.pid);
    ownsPidFile = true;

    // The AI runner drives the canvas through the same HTTP API as the CLI, so it must be able to reach this server.
    if (process.env.AI_PROVIDER && new URL(EXPRESS_SERVER_URL).port !== String(PORT)) {
      logger.warn(`AI is configured but EXPRESS_SERVER_URL (${EXPRESS_SERVER_URL}) is not this server's port ${PORT}; set it so AI runs can reach the canvas.`);
    }
  });

  const shutdown = (signal: NodeJS.Signals): void => {
    logger.info(`Received ${signal}, shutting down canvas server`);
    if (ownsPidFile) removePidFile(PORT);
    server.close(() => {
      releaseDurableStateLockSafely();
      process.exit(0);
    });
    // Force-exit if open sockets keep the server from closing promptly.
    setTimeout(() => {
      releaseDurableStateLockSafely();
      process.exit(0);
    }, 2000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('exit', () => {
    if (ownsPidFile) removePidFile(PORT);
    releaseDurableStateLockSafely();
  });
}

// Start the canvas server only when this file is the process entry point
// (`node dist/server.js`, `npm run canvas`, or spawned by the CLI/MCP
// auto-start). Importing this module must never start the server.
if (isMainModule(import.meta.url)) {
  void startServer().catch(error => {
    logger.error('Failed to start canvas server:', error);
    releaseDurableStateLockSafely();
    process.exit(1);
  });
}

export { startServer };
export default app;
