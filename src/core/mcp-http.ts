import { Readable, pipeline } from 'node:stream';
import { Router } from 'express';
import type { Request, Response } from 'express';
import { createMcpHandler } from '@modelcontextprotocol/server';
import logger from '../utils/logger.js';
import { withCanvas } from './canvas-client.js';
import { excalidrawMcpServerFactory } from './mcp-server.js';

// The canvas lookup in server.ts has already chosen req.canvas, so /mcp and /c/<id>/mcp differ only by that.
export function createMcpRouter(): Router {
  const handler = createMcpHandler(excalidrawMcpServerFactory, {
    onerror: (error: Error) => logger.warn('MCP HTTP error:', error.message)
  });
  const router = Router();

  router.all('/', async (req: Request, res: Response) => {
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    }
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    // express.json has consumed the body stream, so the SDK gets it parsed.
    headers.delete('content-length');
    const request = new Request(`http://${req.headers.host}${req.originalUrl}`, { method: req.method, headers });
    try {
      const response = await withCanvas(req.canvas.id, () => handler.fetch(request, hasBody ? { parsedBody: req.body } : undefined));
      res.status(response.status);
      response.headers.forEach((value, name) => res.setHeader(name, value));
      if (!response.body) return void res.end();
      pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), res, () => {});
    } catch (error) {
      logger.error('MCP HTTP request failed:', error);
      res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
    }
  });

  return router;
}
