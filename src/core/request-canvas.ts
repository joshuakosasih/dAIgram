import type { Canvas } from './canvas.js';

declare global {
  namespace Express {
    // Set for every request by the canvas lookup in server.ts.
    interface Request {
      canvas: Canvas;
    }
  }
}
