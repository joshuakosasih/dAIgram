import type { ServerElement } from '../types.js';

// The widest empty band left between what is kept.
const GAP = 80;
const LINEAR = new Set(['arrow', 'line', 'freedraw']);

/** Moves coordinates so that no empty band between the spans is wider than GAP. Order and overlaps stay as they were. */
function squeezing(spans: Array<[number, number]>): (v: number) => number {
  const gaps: Array<[number, number]> = [];
  let end = -Infinity;
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (end !== -Infinity && from - end > GAP) gaps.push([end, from]);
    end = Math.max(end, to);
  }
  return v => {
    let cut = 0;
    for (const [from, to] of gaps) {
      if (v <= from) break;
      const inside = Math.min(v, to) - from;
      cut += inside - (inside * GAP) / (to - from);
    }
    return v - cut;
  };
}

/** Closes up the space left by what was taken away, the same way in both scenes, so the two still line up. */
export function squeezed(scenes: ServerElement[][]): ServerElement[][] {
  const solid = scenes.flat().filter(e => !LINEAR.has(e.type));
  const x = squeezing(solid.map(e => [e.x, e.x + (e.width ?? 0)]));
  const y = squeezing(solid.map(e => [e.y, e.y + (e.height ?? 0)]));
  return scenes.map(scene => scene.map(e => {
    const moved = { ...e, x: x(e.x), y: y(e.y), frameId: null };
    const points = (e as { points?: Array<[number, number]> }).points;
    if (LINEAR.has(e.type) && points) {
      const to = points.map(([px, py]) => [x(e.x + px) - moved.x, y(e.y + py) - moved.y] as [number, number]);
      const span = (axis: 0 | 1): number => Math.max(...to.map(p => p[axis])) - Math.min(...to.map(p => p[axis]));
      return { ...moved, points: to, width: span(0), height: span(1) } as ServerElement;
    }
    // Text keeps its size: it is not stretched with the space around it.
    if (e.type === 'text') return moved as ServerElement;
    return { ...moved, width: x(e.x + (e.width ?? 0)) - moved.x, height: y(e.y + (e.height ?? 0)) - moved.y } as ServerElement;
  }));
}
