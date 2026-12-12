import { sizeNode } from './diagram-layout.js';
import { expandElementsForExport } from './expand-elements.js';
import { SHAPE_KINDS } from './shapes.js';
import type { ServerElement } from '../types.js';

const NAMES = { database: 'Database', queue: 'Queue', cloud: 'Cloud', person: 'Person' } as const;

/** The shapes as items of Excalidraw's library, drawn as a diagram draws them with a label to type over, so they can be placed from the Library panel. */
export function shapeLibrary() {
  return SHAPE_KINDS.map(kind => ({
    id: `daigram-${kind}`,
    status: 'published',
    created: 0,
    name: NAMES[kind],
    elements: expandElementsForExport(sizeNode({ id: kind, kind, label: NAMES[kind] }, '').build(0, 0) as unknown as ServerElement[], { deterministic: true })
  }));
}
