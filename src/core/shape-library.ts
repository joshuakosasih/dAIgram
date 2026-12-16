import { sizeNode } from './diagram-layout.js';
import { participantComponent } from './sequence-layout.js';
import { expandElementsForExport } from './expand-elements.js';
import { SHAPE_KINDS } from './shapes.js';
import type { ServerElement } from '../types.js';

const NAMES = { database: 'Database', queue: 'Queue', cloud: 'Cloud', person: 'Person' } as const;

const expand = (elements: unknown) => expandElementsForExport(elements as ServerElement[], { deterministic: true });

/** The shapes and components as items of Excalidraw's library, drawn as a diagram draws them with a label to type over, so they can be placed from the Library panel. */
export function shapeLibrary() {
  return [
    ...SHAPE_KINDS.map(kind => ({
      id: `daigram-${kind}`, status: 'published', created: 0, name: NAMES[kind],
      elements: expand(sizeNode({ id: kind, kind, label: NAMES[kind] }, '').build(0, 0))
    })),
    {
      id: 'daigram-table', status: 'published', created: 0, name: 'Table',
      elements: expand(sizeNode({ id: 'table', kind: 'table', label: 'Table', rows: [{ name: 'id', value: 'uuid', marker: 'PK' }, { name: 'name', value: 'text' }, { name: 'owner_id', value: 'uuid', marker: 'FK' }] }, '', { header: 'table-header', body: 'table-body' }).build(0, 0))
    },
    {
      id: 'daigram-participant', status: 'published', created: 0, name: 'Participant',
      elements: expand(participantComponent('Participant', 360))
    }
  ];
}
