import { DEFAULT_COLOR, PALETTE } from './diagram-layout.js';
import { expandElementsForExport } from './expand-elements.js';
import { shapeElements, shapeSize, SHAPE_KINDS } from './shapes.js';
import type { ShapeKind } from './shapes.js';
import type { ServerElement } from '../types.js';

const NAMES: Record<ShapeKind, string> = { database: 'Database', queue: 'Queue', cloud: 'Cloud', person: 'Person' };

/** The shapes as items of Excalidraw's library, with a label to type over, so they can be placed from the Library panel. */
export function shapeLibrary() {
  return SHAPE_KINDS.map(kind => {
    const color = PALETTE[DEFAULT_COLOR[kind]];
    const label = NAMES[kind];
    // The size of a label of its own length at 16 px (the diagrams' own estimate).
    const { width, height } = shapeSize(kind, label.length * 16 * 0.6, 20);
    const lane = [`${kind}:shape`];
    const pieces = shapeElements({
      id: kind, kind, x: 0, y: 0, width, height, label, stroke: color.stroke, fill: color.fill,
      base: { fontSize: 16 }, part: { groupIds: lane, customData: { intent: { id: kind, part: 'shape' } } }, main: { groupIds: lane, customData: { intent: { id: kind, kind } } }
    });
    return { id: `daigram-${kind}`, status: 'published', created: 0, name: label, elements: expandElementsForExport(pieces as unknown as ServerElement[], { deterministic: true }) };
  });
}
