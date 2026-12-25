import type { CallToolResult } from '@modelcontextprotocol/server';
import { COLOR_NAMES } from './diagram-layout.js';
import type { ColorName } from './diagram-layout.js';
import { z } from 'zod';
import { MermaidConfigSchema } from './mermaid-config.js';
import fs from 'fs';
import logger from '../utils/logger.js';
import {
  EXCALIDRAW_ELEMENT_TYPES,
  ServerElement,
  ExcalidrawElementType
} from '../types.js';
import {
  updateElementOnCanvas,
  deleteElementOnCanvas,
  getElementFromCanvas,
  createElementOnCanvas,
  batchCreateElementsOnCanvas,
  batchCreateElementsStrict,
  routeArrowsStrict,
  addComment,
  replyToComment,
  reopenComment,
  replaceElementsOnCanvas,
  getElements,
  searchElements,
  clearCanvas,
  getCanvasSelection,
  exportImage,
  setViewport,
  saveSnapshot,
  getSnapshot,
  ApiResponse,
} from './canvas-client.js';
import { sanitizeFilePath, SCENE_FILE_EXTENSIONS, prepareElement, prepareElementUpdate } from './normalize.js';
import {
  alignElements,
  distributeElements,
  setElementsLocked,
  groupElements,
  ungroupElements
} from './geometry.js';
import { buildSceneFile, importScene } from './scene-io.js';
import { wrapSceneAsObsidianMd } from './obsidian-md.js';
import { describeScene } from './describe.js';
import { compactElement, pageOf } from './compact.js';
import { checkLayout } from './layout-check.js';
import { diffAgainstCanvas, drawDiagram, extractFromCanvas, importMermaid } from './diagram-ops.js';
import { updateDiagram } from './diagram-update-ops.js';
import { createContainer } from './container-ops.js';
import { addFrameAround, cloneElements, fitToText, sceneSummary, deleteElements, moveElements, moveElementsToFrame, reorderElements } from './bulk-ops.js';
import { addFrame, assertOnFrame, describeFrameScene, frameScope, growFrame, intoFrame, listFrameSummaries, reorderFrame } from './frame-ops.js';
import { describeComments, resolveComments } from './comment-ops.js';
import { fromFrameSpace, toFrameSpace } from './frames.js';
import { exportToExcalidrawUrl } from './share-url.js';
import { prepareFeedback } from './feedback.js';
import { WATERMARK_MAX_LENGTH } from './watermark.js';
import { DIAGRAM_DESIGN_GUIDE } from './design-guide.js';
import { sceneState, ensureCanvasReadyForMcpTool, toolNeedsCanvasBeforeDispatch } from './canvas-state.js';

const json = (value: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });

// Shared by export_to_image and get_canvas_screenshot (see IMAGE_RENDER_PROPERTIES)
const imageRenderParams = {
  background: z.boolean().optional(),
  renderer: z.enum(['auto', 'node', 'browser']).optional(),
  dark: z.boolean().optional(),
  scale: z.number().min(1).max(4).optional(),
  padding: z.number().min(0).optional(),
  elementIds: z.array(z.string()).min(1).optional(),
  frameId: z.string().optional(),
  embedScene: z.boolean().default(false),
  watermark: z.string().max(WATERMARK_MAX_LENGTH).optional()
};

// Points schema: accept both {x, y} objects and [x, y] tuples
const PointObjectSchema = z.object({ x: z.number(), y: z.number() });
const PointTupleSchema = z.tuple([z.number(), z.number()]);
const PointSchema = z.union([PointObjectSchema, PointTupleSchema]);

// Schema definitions using zod
const ElementSchema = z.object({
  id: z.string().optional(),
  type: z.enum(Object.values(EXCALIDRAW_ELEMENT_TYPES) as [ExcalidrawElementType, ...ExcalidrawElementType[]]),
  x: z.number(),
  y: z.number(),
  width: z.number().optional(),
  height: z.number().optional(),
  points: z.array(PointSchema).optional(),
  backgroundColor: z.string().optional(),
  strokeColor: z.string().optional(),
  strokeWidth: z.number().optional(),
  roughness: z.number().optional(),
  opacity: z.number().optional(),
  text: z.string().optional(),
  fontSize: z.number().optional(),
  fontFamily: z.union([z.string(), z.number()]).optional(),
  groupIds: z.array(z.string()).optional(),
  locked: z.boolean().optional(),
  strokeStyle: z.string().optional(),
  roundness: z.object({ type: z.number(), value: z.number().optional() }).nullable().optional(),
  fillStyle: z.string().optional(),
  elbowed: z.boolean().optional(),
  startElementId: z.string().optional(),
  endElementId: z.string().optional(),
  endArrowhead: z.string().optional(),
  startArrowhead: z.string().optional(),
  customData: z.record(z.string(), z.unknown()).refine((value) => JSON.stringify(value).length <= 4096, 'customData is limited to 4096 characters').optional(),
});

// zod drops fields it does not know, so a `label` would otherwise be a silent no-op that reports success.
const refuseLabel = (args: Record<string, unknown> = {}): void => {
  if ('label' in args) throw new Error('"label" is not a field of an element: the label of a shape or an arrow is set with "text".');
};

const ElementIdSchema = z.object({
  id: z.string()
});

const ElementIdsSchema = z.object({
  elementIds: z.array(z.string())
});

const GroupIdSchema = z.object({
  groupId: z.string()
});

const AlignElementsSchema = z.object({
  elementIds: z.array(z.string()),
  alignment: z.enum(['left', 'center', 'right', 'top', 'middle', 'bottom'])
});

const DistributeElementsSchema = z.object({
  elementIds: z.array(z.string()),
  direction: z.enum(['horizontal', 'vertical'])
});

const QuerySchema = z.object({
  limit: z.number().int().positive().max(1000).optional(),
  offset: z.number().int().min(0).optional(),
  fields: z.array(z.string()).optional(),
  type: z.enum(Object.values(EXCALIDRAW_ELEMENT_TYPES) as [ExcalidrawElementType, ...ExcalidrawElementType[]]).optional(),
  filter: z.record(z.any()).optional(),
  bbox: z.object({
    x_min: z.number().optional(),
    x_max: z.number().optional(),
    y_min: z.number().optional(),
    y_max: z.number().optional()
  }).optional()
});

const ResourceSchema = z.object({
  resource: z.enum(['scene', 'library', 'theme', 'elements'])
});

/**
 * Dispatches one `tools/call` invocation. Era-agnostic on purpose: the same
 * dispatcher backs a 2025-era connection opened with `initialize` and a
 * 2026-07-28 connection that starts with `server/discover` (or with a bare
 * `tools/call`), so tool behaviour can never drift between the two.
 */
export async function callExcalidrawTool(
  name: string,
  args: Record<string, unknown> | undefined,
  { overHttp = false }: { overHttp?: boolean } = {}
): Promise<CallToolResult> {
  try {
    logger.info(`Handling tool call: ${name}`);

    if (toolNeedsCanvasBeforeDispatch(name)) {
      await ensureCanvasReadyForMcpTool();
    }
    
    switch (name) {
      case 'create_element': {
        refuseLabel(args);
        const params = ElementSchema.parse(args);
        logger.info('Creating element via MCP', { type: params.type });

        const excalidrawElement = prepareElement(params);

        // Create element directly on HTTP server (no local storage)
        const canvasElement = await createElementOnCanvas(excalidrawElement);

        if (!canvasElement) {
          throw new Error('Failed to create element: HTTP server unavailable');
        }

        logger.info('Element created via MCP and synced to canvas', {
          id: excalidrawElement.id,
          type: excalidrawElement.type,
          synced: !!canvasElement
        });

        return {
          content: [{
            type: 'text',
            text: `Element created successfully!\n\n${JSON.stringify(compactElement(canvasElement), null, 2)}\n\n✅ Synced to canvas`
          }]
        };
      }
      case 'update_element': {
        refuseLabel(args);
        const params = ElementIdSchema.merge(ElementSchema.partial()).extend({ frame: z.string().optional() }).parse(args);
        const { id, frame: frameRef, ...updates } = params;

        if (!id) throw new Error('Element ID is required');

        // Fetch the element's actual type so text→label conversion only
        // applies to non-text shapes (update payloads rarely carry `type`)
        const existing = await getElementFromCanvas(id);
        const scope = frameRef === undefined ? undefined : await frameScope(frameRef);
        if (scope) {
          if (!existing) throw new Error(`Element ${id} not found`);
          assertOnFrame(existing, scope.frame);
        }
        const excalidrawElement = prepareElementUpdate(id, scope ? fromFrameSpace(updates, scope.frame) : updates, existing?.type);

        // Update element directly on HTTP server (no local storage)
        const canvasElement = await updateElementOnCanvas(excalidrawElement);
        
        if (!canvasElement) {
          throw new Error('Failed to update element: HTTP server unavailable or element not found');
        }
        
        logger.info('Element updated via MCP and synced to canvas', { 
          id: excalidrawElement.id, 
          synced: !!canvasElement 
        });
        
        const frameGrew = scope ? await growFrame(scope, [canvasElement]) : undefined;
        const shown = compactElement(scope ? toFrameSpace(canvasElement, scope.frame) : canvasElement);

        return {
          content: [{ 
            type: 'text', 
            text: `Element updated successfully!\n\n${JSON.stringify(frameGrew ? { frameGrew, element: shown } : shown, null, 2)}\n\n✅ Synced to canvas` 
          }]
        };
      }
      
      case 'delete_element': {
        const params = ElementIdSchema.parse(args);
        const { id } = params;

        // Delete element directly on HTTP server (no local storage)
        const canvasResult = await deleteElementOnCanvas(id);

        if (!canvasResult || !(canvasResult as ApiResponse).success) {
          throw new Error('Failed to delete element: HTTP server unavailable or element not found');
        }

        const result = { id, deleted: true, syncedToCanvas: true };
        logger.info('Element deleted via MCP and synced to canvas', result);

        return {
          content: [{
            type: 'text',
            text: `Element deleted successfully!\n\n${JSON.stringify(result, null, 2)}\n\n✅ Synced to canvas`
          }]
        };
      }
      
      case 'query_elements': {
        const params = QuerySchema.extend({ frame: z.string().optional() }).parse(args || {});
        const { type, filter, bbox, frame: frameRef, limit, offset, fields } = params;
        const scope = frameRef === undefined ? undefined : await frameScope(frameRef);
        const [ox, oy] = scope ? [scope.frame.x, scope.frame.y] : [0, 0];

        try {
          // Build query parameters
          const queryParams = new URLSearchParams();
          if (type) queryParams.set('type', type);
          if (bbox) {
            if (bbox.x_min !== undefined) queryParams.set('x_min', String(bbox.x_min + ox));
            if (bbox.x_max !== undefined) queryParams.set('x_max', String(bbox.x_max + ox));
            if (bbox.y_min !== undefined) queryParams.set('y_min', String(bbox.y_min + oy));
            if (bbox.y_max !== undefined) queryParams.set('y_max', String(bbox.y_max + oy));
          }

          // Query elements from HTTP server
          const found = await searchElements(queryParams);
          const elements = scope ? found.filter(e => e.frameId === scope.frame.id).map(e => toFrameSpace(e, scope.frame)) : found;
          // REST query parameters are strings. Compare filters locally to
          // preserve boolean and numeric values supplied by MCP clients.
          const results = filter
            ? elements.filter(element => Object.entries(filter).every(
              ([key, value]) => (element as unknown as Record<string, unknown>)[key] === value
            ))
            : elements;

          return json(pageOf(results, { limit, offset, fields }));
        } catch (error) {
          throw new Error(`Failed to query elements: ${(error as Error).message}`);
        }
      }
      case 'get_resource': {
        const params = ResourceSchema.parse(args);
        const { resource } = params;
        logger.info('Getting resource', { resource });

        let result: any;
        switch (resource) {
          case 'scene':
            result = {
              theme: sceneState.theme,
              viewport: sceneState.viewport,
              selectedElements: Array.from(sceneState.selectedElements)
            };
            break;
          case 'library':
          case 'elements':
            try {
              await ensureCanvasReadyForMcpTool();
              // Get elements from HTTP server
              result = {
                elements: await getElements()
              };
            } catch (error) {
              throw new Error(`Failed to get elements: ${(error as Error).message}`);
            }
            break;
          case 'theme':
            result = {
              theme: sceneState.theme
            };
            break;
          default:
            throw new Error(`Unknown resource: ${resource}`);
        }

        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]
        };
      }
      case 'group_elements': {
        const params = ElementIdsSchema.parse(args);
        const { elementIds } = params;

        try {
          const result = await groupElements(elementIds);

          // Keep the legacy in-process group map in sync
          sceneState.groups.set(result.groupId, elementIds);

          logger.info('Grouping elements', { elementIds, groupId: result.groupId, successCount: result.successCount });

          return {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]
          };
        } catch (error) {
          throw new Error(`Failed to group elements: ${(error as Error).message}`);
        }
      }
      case 'ungroup_elements': {
        const params = GroupIdSchema.parse(args);
        const { groupId } = params;

        try {
          // Prefer the legacy in-process member list when present; otherwise
          // canvas element groupIds are the source of truth (works even after
          // an MCP server restart).
          const knownMemberIds = sceneState.groups.get(groupId);
          const result = await ungroupElements(groupId, knownMemberIds);
          sceneState.groups.delete(groupId);

          logger.info('Ungrouping elements', { groupId, elementIds: result.elementIds, successCount: result.successCount });

          return {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]
          };
        } catch (error) {
          throw new Error(`Failed to ungroup elements: ${(error as Error).message}`);
        }
      }
      case 'align_elements': {
        const params = AlignElementsSchema.parse(args);
        const { elementIds, alignment } = params;
        logger.info('Aligning elements', { elementIds, alignment });

        const result = await alignElements(elementIds, alignment);

        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]
        };
      }
      case 'distribute_elements': {
        const params = DistributeElementsSchema.parse(args);
        const { elementIds, direction } = params;
        logger.info('Distributing elements', { elementIds, direction });

        const result = await distributeElements(elementIds, direction);

        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]
        };
      }
      case 'lock_elements': {
        const params = ElementIdsSchema.parse(args);
        const { elementIds } = params;

        try {
          const { successCount } = await setElementsLocked(elementIds, true);

          const result = { locked: true, elementIds, successCount };
          return {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]
          };
        } catch (error) {
          throw new Error(`Failed to lock elements: ${(error as Error).message}`);
        }
      }
      case 'unlock_elements': {
        const params = ElementIdsSchema.parse(args);
        const { elementIds } = params;

        try {
          const { successCount } = await setElementsLocked(elementIds, false);

          const result = { unlocked: true, elementIds, successCount };
          return {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]
          };
        } catch (error) {
          throw new Error(`Failed to unlock elements: ${(error as Error).message}`);
        }
      }
      case 'create_from_mermaid': {
        const params = z.object({
          mermaidDiagram: z.string(),
          config: MermaidConfigSchema.optional()
        }).parse(args);

        logger.info('Creating Excalidraw elements from Mermaid diagram via MCP', {
          diagramLength: params.mermaidDiagram.length,
          hasConfig: !!params.config
        });

        try {
          const result = await importMermaid(params.mermaidDiagram, params.config);

          logger.info('Mermaid diagram converted', {
            success: result.success,
            count: result.count
          });

          return {
            content: [{
              type: 'text',
              text: JSON.stringify(result, null, 2)
            }]
          };
        } catch (error) {
          throw new Error(`Failed to process Mermaid diagram: ${(error as Error).message}`);
        }
      }
      case 'batch_create_elements': {
        const params = z.object({ elements: z.array(ElementSchema), frame: z.string().optional() }).parse(args);
        logger.info('Batch creating elements via MCP', { count: params.elements.length });

        const scope = params.frame === undefined ? undefined : await frameScope(params.frame);
        const createdElements: ServerElement[] = params.elements.map(elementData => prepareElement(scope ? intoFrame(elementData, scope) : elementData));

        const canvasElements = await batchCreateElementsStrict(createdElements);

        const frameGrew = scope ? await growFrame(scope, canvasElements) : undefined;
        // Ids, not the elements: echoing a large batch back is what overwhelms an agent's context.
        const result = {
          success: true,
          count: canvasElements.length,
          ids: canvasElements.map(e => e.id),
          syncedToCanvas: true,
          scene: await sceneSummary(),
          ...(frameGrew ? { frameGrew } : {})
        };

        logger.info('Batch elements created via MCP and synced to canvas', {
          count: result.count,
          synced: result.syncedToCanvas
        });

        return {
          content: [{
            type: 'text',
            text: `${result.count} elements created successfully!\n\n${JSON.stringify(result, null, 2)}\n\n${result.syncedToCanvas ? '✅ All elements synced to canvas' : '⚠️  Canvas sync failed (elements still created locally)'}`
          }]
        };
      }
      case 'get_element': {
        const { id, frame: frameRef } = ElementIdSchema.extend({ frame: z.string().optional() }).parse(args);

        const element = await getElementFromCanvas(id);
        if (!element) {
          throw new Error(`Element ${id} not found`);
        }
        const scope = frameRef === undefined ? undefined : await frameScope(frameRef);
        if (scope) assertOnFrame(element, scope.frame);

        return {
          content: [{ type: 'text', text: JSON.stringify(scope ? toFrameSpace(element, scope.frame) : element, null, 2) }]
        };
      }

      case 'get_selection': {
        const selectedElementIds = await getCanvasSelection();
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              selectedElementIds,
              count: selectedElementIds.length
            }, null, 2)
          }]
        };
      }

      case 'clear_canvas': {
        logger.info('Clearing canvas via MCP');

        const data = await clearCanvas();

        return {
          content: [{
            type: 'text',
            text: `Canvas cleared.\n\n${JSON.stringify(data, null, 2)}`
          }]
        };
      }
      case 'export_scene': {
        const params = z.object({
          filePath: z.string().optional()
        }).parse(args || {});

        logger.info('Exporting scene via MCP');

        const { scene, elementCount } = await buildSceneFile();

        if (params.filePath) {
          const safePath = sanitizeFilePath(params.filePath, SCENE_FILE_EXTENSIONS);
          const asObsidianMd = params.filePath.endsWith('.md');
          const output = asObsidianMd
            ? wrapSceneAsObsidianMd(scene)
            : JSON.stringify(scene, null, 2);
          fs.writeFileSync(safePath, output, 'utf-8');
          return {
            content: [{
              type: 'text',
              text: `Scene exported to ${safePath} (${elementCount} elements${asObsidianMd ? ', Obsidian .excalidraw.md format' : ''})`
            }]
          };
        }

        return {
          content: [{
            type: 'text',
            text: JSON.stringify(scene, null, 2)
          }]
        };
      }
      case 'import_scene': {
        const params = z.object({
          filePath: z.string().optional(),
          data: z.string().optional(),
          mode: z.enum(['replace', 'merge'])
        }).parse(args);

        logger.info('Importing scene via MCP', { mode: params.mode });

        const result = await importScene(params);

        return {
          content: [{
            type: 'text',
            text: `Imported ${result.count} elements${result.fileCount > 0 ? ` and ${result.fileCount} files` : ''} (mode: ${result.mode})\n\n✅ Synced to canvas`
          }]
        };
      }
      case 'export_to_image': {
        const { filePath, ...params } = z.object({
          format: z.enum(['png', 'svg']),
          filePath: z.string().optional(),
          ...imageRenderParams
        }).parse(args);
        if (params.embedScene && params.format !== 'png') {
          throw new Error('embedScene is only supported for PNG exports');
        }

        logger.info('Exporting to image via MCP', { format: params.format, renderer: params.renderer ?? 'auto' });

        const result = await exportImage(params);
        const details = [
          `renderer: ${result.renderer ?? 'browser'}`,
          ...(result.width !== undefined ? [`${result.width}x${result.height}px`] : []),
          ...(result.warnings ?? []).map(w => `warning: ${w}`)
        ].join(', ');

        if (filePath) {
          const safeImagePath = sanitizeFilePath(filePath, [`.${params.format}`]);
          if (params.format === 'svg') {
            fs.writeFileSync(safeImagePath, result.data, 'utf-8');
          } else {
            fs.writeFileSync(safeImagePath, Buffer.from(result.data, 'base64'));
          }
          return {
            content: [{
              type: 'text',
              text: `Image exported to ${safeImagePath} (format: ${params.format}, ${details})`
            }]
          };
        }

        return {
          content: [{
            type: 'text',
            text: params.format === 'svg'
              ? result.data
              : `Base64 ${params.format} data (${result.data.length} chars, ${details}). get_canvas_screenshot returns the picture itself; filePath saves it to disk.`
          }]
        };
      }
      case 'duplicate_elements': {
        const params = z.object({
          elementIds: z.array(z.string()),
          offsetX: z.number().optional(),
          offsetY: z.number().optional(),
          frame: z.string().optional()
        }).parse(args);

        logger.info('Duplicating elements via MCP', { count: params.elementIds.length });
        const { copies, frameGrew } = await cloneElements(params.elementIds, { offsetX: params.offsetX, offsetY: params.offsetY, frame: params.frame });
        return json({ success: true, count: copies.length, ids: copies.map(e => e.id), ...(frameGrew ? { frameGrew } : {}) });
      }
      case 'delete_elements': {
        const { ids } = z.object({ ids: z.array(z.string()).min(1) }).parse(args);
        const deleted = await deleteElements(ids);
        return json({ success: true, deleted: deleted.length, ids: deleted });
      }
      case 'move_elements': {
        const { ids, dx, dy } = z.object({ ids: z.array(z.string()).min(1), dx: z.number().finite().default(0), dy: z.number().finite().default(0) }).parse(args);
        const moved = await moveElements(ids, dx, dy);
        return json({ success: true, moved: moved.length, ids: moved });
      }
      case 'check_layout': {
        const { frame } = z.object({ frame: z.string().optional() }).parse(args ?? {});
        const all = await getElements();
        const scope = frame === undefined ? undefined : (await frameScope(frame)).frame;
        return json(checkLayout(scope ? all.filter(e => e.id === scope.id || e.frameId === scope.id) : all));
      }
      case 'layout_diagram':
        return json(await drawDiagram(args));
      case 'update_diagram':
        return json(await updateDiagram(args));
      case 'extract_diagram':
        return json(await extractFromCanvas(args));
      case 'diff_diagram':
        return json(await diffAgainstCanvas(args));
      case 'route_arrows': {
        const { ids, trunk } = z.object({ ids: z.array(z.string()).min(1).optional(), trunk: z.boolean().optional() }).parse(args ?? {});
        return json({ success: true, ...(await routeArrowsStrict(ids, trunk)) });
      }
      case 'create_container': {
        const { ids, title, padding, color } = z.object({ ids: z.array(z.string()).min(1), title: z.string().min(1).max(60), padding: z.number().min(0).max(400).optional(), color: z.enum(COLOR_NAMES as [ColorName, ...ColorName[]]).optional() }).parse(args);
        return json({ success: true, ...(await createContainer(ids, title, { padding, color })) });
      }
      case 'reorder_elements': {
        const { ids, to } = z.object({ ids: z.array(z.string()).min(1), to: z.enum(['back', 'front']) }).parse(args);
        return json({ success: true, moved: await reorderElements(ids, to) });
      }
      case 'fit_to_text': {
        const { ids } = z.object({ ids: z.array(z.string()).min(1) }).parse(args);
        const { fitted, frameGrew } = await fitToText(ids);
        return json({ success: true, fitted, unchanged: ids.length - fitted.length, ...(frameGrew ? { frameGrew } : {}) });
      }
      case 'move_elements_to_frame': {
        const { ids, frame } = z.object({ ids: z.array(z.string()).min(1), frame: z.string() }).parse(args);
        return json({ success: true, ...(await moveElementsToFrame(ids, frame)) });
      }
      case 'snapshot_scene': {
        const params = z.object({ name: z.string() }).parse(args);
        logger.info('Saving snapshot via MCP', { name: params.name });

        const result = await saveSnapshot(params.name);

        return {
          content: [{
            type: 'text',
            text: `Snapshot "${params.name}" saved (${result.elementCount} elements)\n\n${JSON.stringify(result, null, 2)}`
          }]
        };
      }
      case 'restore_snapshot': {
        const params = z.object({ name: z.string() }).parse(args);
        logger.info('Restoring snapshot via MCP', { name: params.name });

        // Fetch the snapshot
        let snapshot: { name: string; elements: ServerElement[]; createdAt: string };
        try {
          snapshot = await getSnapshot(params.name);
        } catch {
          throw new Error(`Snapshot "${params.name}" not found`);
        }

        // One atomic replace: a snapshot the server rejects leaves the canvas as is
        const restored = await replaceElementsOnCanvas(snapshot.elements);
        if (!restored) {
          throw new Error(`Failed to restore snapshot "${params.name}": the canvas rejected it or is unreachable (current canvas unchanged)`);
        }

        return {
          content: [{
            type: 'text',
            text: `Snapshot "${params.name}" restored (${snapshot.elements.length} elements)\n\n✅ Canvas updated`
          }]
        };
      }
      case 'describe_scene': {
        logger.info('Describing scene via MCP');

        const { frame: frameRef } = z.object({ frame: z.string().optional() }).parse(args ?? {});
        if (frameRef !== undefined) {
          return { content: [{ type: 'text', text: await describeFrameScene(frameRef, 'pass frame to batch_create_elements to stay in these coordinates.') }] };
        }

        const allElements = await getElements();

        return {
          content: [{ type: 'text', text: describeScene(allElements) }]
        };
      }
      case 'get_canvas_screenshot': {
        const params = z.object(imageRenderParams).parse(args || {});

        logger.info('Taking canvas screenshot via MCP', { renderer: params.renderer ?? 'auto' });

        const result = await exportImage({ format: 'png', ...params });
        const warnings = (result.warnings ?? []).map(w => ` Warning: ${w}.`).join('');

        return {
          content: [
            {
              type: 'image' as const,
              data: result.data,
              mimeType: 'image/png'
            },
            {
              type: 'text',
              text: `Canvas screenshot captured (${result.renderer ?? 'browser'} renderer${result.width !== undefined ? `, ${result.width}x${result.height}px` : ''}). This is what the diagram currently looks like.${warnings}`
            }
          ]
        };
      }
      case 'submit_feedback': {
        const params = z.object({ text: z.string().min(1).max(20000), title: z.string().max(120).optional(), diagnostics: z.boolean().optional() }).parse(args);
        // An HTTP caller is elsewhere: a copy would fill the server's disk, and its path means nothing to them.
        const result = await prepareFeedback(params.text, params.title, { diagnose: params.diagnostics ?? true, save: !overHttp });
        return json({ ...result, next: 'Nothing has been sent. Give the user issueUrl to open, read and send as a GitHub issue.' });
      }
      case 'list_frames':
        return json(await listFrameSummaries());
      case 'add_frame': {
        const params = z.object({
          name: z.string().min(1), width: z.number().positive().optional(), height: z.number().positive().optional(),
          around: z.array(z.string()).min(1).optional(), padding: z.number().min(0).optional()
        }).parse(args);
        if (params.around) return json({ success: true, ...(await addFrameAround(params.name, params.around, params.padding)) });
        return json({ success: true, frame: await addFrame(params.name, params) });
      }
      case 'reorder_frame': {
        const params = z.object({ frame: z.string(), position: z.number().int().min(1) }).parse(args);
        return json({ success: true, order: await reorderFrame(params.frame, params.position) });
      }
      case 'list_comments': {
        const params = z.object({ status: z.enum(['open', 'resolved']).optional(), frame: z.string().optional() }).parse(args ?? {});
        return json(await describeComments(params.status, params.frame));
      }
      case 'add_comment': {
        const params = z.object({ text: z.string().min(1), elementId: z.string().optional(), x: z.number().optional(), y: z.number().optional() })
          .refine(p => (p.x === undefined) === (p.y === undefined), { message: 'Give both x and y, or neither' })
          .parse(args);
        return json(await addComment({
          text: params.text,
          from: 'agent',
          ...(params.elementId ? { anchorElementId: params.elementId } : {}),
          ...(params.x !== undefined && params.y !== undefined ? { x: params.x, y: params.y } : {})
        }));
      }
      case 'reply_to_comment': {
        const params = z.object({ id: z.string(), text: z.string().min(1) }).parse(args);
        return json(await replyToComment(params.id, params.text));
      }
      case 'resolve_comments': {
        const params = z.object({ ids: z.array(z.string()).min(1), note: z.string().optional() }).parse(args);
        return json({ success: true, resolved: await resolveComments(params.ids, params.note) });
      }
      case 'reopen_comment': {
        const params = z.object({ id: z.string() }).parse(args);
        return json(await reopenComment(params.id));
      }
      case 'read_diagram_guide': {
        return {
          content: [{ type: 'text', text: DIAGRAM_DESIGN_GUIDE }]
        };
      }

      case 'export_to_excalidraw_url': {
        logger.info('Exporting to excalidraw.com URL');

        const urlExportElements = await getElements();
        const shareUrl = await exportToExcalidrawUrl(urlExportElements);

        return {
          content: [{
            type: 'text',
            text: `Diagram exported to ${new URL(shareUrl).host}!\n\nShareable URL: ${shareUrl}\n\nAnyone with this link can view and edit the diagram.`
          }]
        };
      }
      case 'set_viewport': {
        const viewportParams = z.object({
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
        }).parse(args || {});

        logger.info('Setting viewport via MCP', viewportParams);

        const viewportResult = await setViewport(viewportParams);

        if (!viewportResult.success) {
          throw new Error(viewportResult.message || 'Viewport update failed');
        }

        return {
          content: [{
            type: 'text',
            text: `Viewport updated successfully.\n\n${JSON.stringify(viewportResult, null, 2)}`
          }]
        };
      }
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (error) {
    logger.error(`Error handling tool call: ${(error as Error).message}`, { error });
    return {
      content: [{ type: 'text', text: `Error: ${(error as Error).message}` }],
      isError: true
    };
  }
}
