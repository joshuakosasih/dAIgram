import { Router, Request, Response } from 'express';
import logger from '../utils/logger.js';
import { CanvasError } from './canvas-registry.js';
import type { CanvasRegistry } from './canvas-registry.js';
import type { Canvas } from './canvas.js';

const summary = (canvas: Canvas): { id: string; uid: string; name: string; createdAt: string; folder?: string } =>
  ({ id: canvas.id, uid: canvas.uid, name: canvas.name, createdAt: canvas.createdAt, folder: canvas.folder });

// Listing, creating, renaming, moving between folders, duplicating and removing canvases. A canvas's own scene is reached under /c/<id>.
export function createCanvasRouter(registry: CanvasRegistry, onRemoved: (canvas: Canvas) => void): Router {
  const router = Router();

  const respond = (res: Response, run: () => object): void => {
    try {
      res.json({ success: true, ...run() });
    } catch (error) {
      if (!(error instanceof CanvasError)) logger.error('Canvas request failed:', error);
      res.status(error instanceof CanvasError ? error.status : 500).json({ success: false, error: (error as Error).message });
    }
  };

  router.get('/', (_req: Request, res: Response) => respond(res, () => ({ canvases: registry.list() })));
  router.post('/', (req: Request, res: Response) => respond(res, () => ({ canvas: summary(registry.create(req.body?.name)) })));
  router.put('/:id', (req: Request, res: Response) => respond(res, () => ({ canvas: summary(registry.update(req.params.id!, { name: req.body?.name, folder: req.body?.folder })) })));
  router.post('/:id/duplicate', (req: Request, res: Response) => respond(res, () => ({ canvas: summary(registry.duplicate(req.params.id!, req.body?.name)) })));
  router.delete('/:id', (req: Request, res: Response) => respond(res, () => {
    const removed = registry.remove(req.params.id!);
    onRemoved(removed);
    return { canvas: summary(removed) };
  }));

  return router;
}
