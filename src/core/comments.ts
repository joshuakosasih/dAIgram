import { Router, Request, Response } from 'express';
import logger from '../utils/logger.js';
import { generateId } from '../types.js';
import type { Canvas } from './canvas.js';
import type { CanvasComment, WebSocketMessage } from '../types.js';
import { commitCanvasMutation } from './canvas-persistence.js';

// The whole checkpoint is rewritten on every canvas change, so the worst case stays near 20 MB.
const MAX_COMMENTS = 200;
const MAX_MESSAGES = 50;
const MAX_TEXT_CHARS = 2000;
const MAX_COORDINATE = 1e7;

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const text = (value: unknown): string => {
  if (typeof value !== 'string' || value.trim().length === 0) throw new HttpError(400, 'text is required');
  if (value.length > MAX_TEXT_CHARS) throw new HttpError(400, `text is limited to ${MAX_TEXT_CHARS} characters`);
  return value;
};

const author = (value: unknown, fallback: 'user' | 'agent'): 'user' | 'agent' => {
  if (value === undefined) return fallback;
  if (value !== 'user' && value !== 'agent') throw new HttpError(400, 'from must be "user" or "agent"');
  return value;
};

const coordinate = (value: unknown, name: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE) {
    throw new HttpError(400, `${name} must be a number within ±${MAX_COORDINATE}`);
  }
  return value;
};

const find = (canvas: Canvas, id: string): CanvasComment => {
  const comment = canvas.comments.get(id);
  if (!comment) throw new HttpError(404, 'Comment not found');
  return comment;
};

export function createCommentRouter(broadcast: (canvas: Canvas, message: WebSocketMessage) => void): Router {
  const router = Router();

  const respond = (req: Request, res: Response, run: (canvas: Canvas) => unknown): void => {
    try {
      res.json({ success: true, ...(run(req.canvas) as object) });
    } catch (error) {
      if (!(error instanceof HttpError)) logger.error('Comment request failed:', error);
      res.status(error instanceof HttpError ? error.status : 500).json({ success: false, error: (error as Error).message });
    }
  };

  const change = (canvas: Canvas, comment: CanvasComment, mutate: (draft: CanvasComment) => void): CanvasComment => {
    commitCanvasMutation(canvas, () => {
      mutate(comment);
      comment.updatedAt = new Date().toISOString();
    });
    broadcast(canvas, { type: 'comment_updated', comment });
    return comment;
  };

  router.get('/', (req: Request, res: Response) => {
    respond(req, res, (canvas) => {
      const status = req.query.status;
      if (status !== undefined && status !== 'open' && status !== 'resolved') {
        throw new HttpError(400, 'status must be "open" or "resolved"');
      }
      const list = Array.from(canvas.comments.values()).filter(c => status === undefined || c.status === status);
      return { comments: list, count: list.length };
    });
  });

  router.post('/', (req: Request, res: Response) => {
    respond(req, res, (canvas) => {
      const body = req.body;
      const message = { from: author(body.from, 'user'), text: text(body.text), at: new Date().toISOString() };
      if (canvas.comments.size >= MAX_COMMENTS) throw new HttpError(409, `Comments are limited to ${MAX_COMMENTS}; delete some first`);

      if (body.anchorElementId !== undefined && typeof body.anchorElementId !== 'string') throw new HttpError(400, 'anchorElementId must be a string');
      const anchor = body.anchorElementId === undefined ? undefined : canvas.elements.get(body.anchorElementId);
      if (body.anchorElementId !== undefined && !anchor) throw new HttpError(400, 'anchorElementId does not match an element');
      const x = coordinate(body.x === undefined && anchor ? anchor.x + (anchor.width ?? 0) : body.x, 'x');
      const y = coordinate(body.y === undefined && anchor ? anchor.y : body.y, 'y');

      // Comments from before numbers were kept are numbered first, in the order they were made.
      const existing = [...canvas.comments.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
      let last = Math.max(0, ...existing.map(c => c.number ?? 0));
      const comment: CanvasComment = {
        id: generateId(),
        number: 0,
        x,
        y,
        ...(anchor ? { anchorElementId: anchor.id, dx: x - anchor.x, dy: y - anchor.y } : {}),
        status: 'open',
        messages: [message],
        createdAt: message.at,
        updatedAt: message.at,
      };
      const unnumbered = existing.filter(old => old.number === undefined);
      commitCanvasMutation(canvas, () => {
        for (const old of unnumbered) old.number = ++last;
        comment.number = last + 1;
        canvas.comments.set(comment.id, comment);
      });
      for (const old of unnumbered) broadcast(canvas, { type: 'comment_updated', comment: old });
      broadcast(canvas, { type: 'comment_updated', comment });
      return { comment };
    });
  });

  router.post('/:id/messages', (req: Request, res: Response) => {
    respond(req, res, (canvas) => {
      const comment = find(canvas, req.params.id!);
      if (comment.messages.length >= MAX_MESSAGES) throw new HttpError(409, `A comment is limited to ${MAX_MESSAGES} messages`);
      const message = { from: author(req.body.from, 'user'), text: text(req.body.text), at: new Date().toISOString() };
      return { comment: change(canvas, comment, draft => draft.messages.push(message)) };
    });
  });

  router.post('/:id/resolve', (req: Request, res: Response) => {
    respond(req, res, (canvas) => {
      const comment = find(canvas, req.params.id!);
      const note = req.body.note;
      const message = note === undefined ? null : { from: author(req.body.from, 'agent'), text: text(note), at: new Date().toISOString() };
      return {
        comment: change(canvas, comment, draft => {
          draft.status = 'resolved';
          if (message) draft.messages.push(message);
        }),
      };
    });
  });

  router.post('/:id/reopen', (req: Request, res: Response) => {
    respond(req, res, (canvas) => ({ comment: change(canvas, find(canvas, req.params.id!), draft => { draft.status = 'open'; }) }));
  });

  router.delete('/:id', (req: Request, res: Response) => {
    respond(req, res, (canvas) => {
      const comment = find(canvas, req.params.id!);
      commitCanvasMutation(canvas, () => canvas.comments.delete(comment.id));
      broadcast(canvas, { type: 'comment_deleted', id: comment.id });
      return {};
    });
  });

  return router;
}
