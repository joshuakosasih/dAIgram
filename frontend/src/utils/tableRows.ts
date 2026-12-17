import { convertToExcalidrawElements } from '@excalidraw/excalidraw'
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types'

interface Intent { id?: string; kind?: string; part?: string }

const intentOf = (element: ExcalidrawElement): Intent => (element.customData?.intent ?? {}) as Intent

export interface Table {
  id: string
  card: ExcalidrawElement
  header: ExcalidrawElement | undefined
  rows: ExcalidrawElement[]
}

// A table drawn by daigram is a group: an invisible card, a title bar and one rectangle per row (customData.intent says which).
export function tableAt(elements: readonly ExcalidrawElement[], selected: Readonly<Record<string, boolean>>): Table | null {
  const byId = new Map(elements.map((e) => [e.id, e]))
  const ids = new Set<string>()
  for (const element of elements) {
    if (!selected[element.id] || element.isDeleted) continue
    const owner = (element.type === 'text' && element.containerId ? byId.get(element.containerId) : undefined) ?? element
    const intent = intentOf(owner)
    if (intent.id && (intent.kind === 'table' || intent.part === 'header' || intent.part === 'row')) ids.add(intent.id)
  }
  if (ids.size !== 1) return null
  const id = [...ids][0]!
  const parts = elements.filter((e) => !e.isDeleted && intentOf(e).id === id)
  const card = parts.find((e) => intentOf(e).kind === 'table')
  if (!card) return null
  return {
    id,
    card,
    header: parts.find((e) => intentOf(e).part === 'header'),
    rows: parts.filter((e) => intentOf(e).part === 'row').sort((a, b) => a.y - b.y)
  }
}

const touch = <T extends ExcalidrawElement>(element: T, patch: Partial<T>): T =>
  ({ ...element, ...patch, version: element.version + 1, versionNonce: Math.floor(Math.random() * 2 ** 31) })

const ROW_HEIGHT = 32

// The scene with one more row under the last one, in the table's group, and the card grown to hold it.
export function withRowAdded(elements: readonly ExcalidrawElement[], table: Table): ExcalidrawElement[] {
  const last = table.rows.at(-1)
  const above = last ?? table.header ?? table.card
  const height = last?.height ?? ROW_HEIGHT
  const taken = new Set(elements.map((e) => e.id))
  let n = table.rows.length + 1
  while (taken.has(`${table.id}:row-${n}`)) n++
  const style = last ?? table.header
  const [row, text] = convertToExcalidrawElements([{
    type: 'rectangle',
    id: `${table.id}:row-${n}`,
    x: table.card.x,
    y: above.y + above.height,
    width: table.card.width,
    height,
    strokeColor: style?.strokeColor ?? '#1e1e1e',
    backgroundColor: '#ffffff',
    fillStyle: 'solid',
    roughness: 0,
    roundness: null,
    groupIds: [...table.card.groupIds],
    customData: { intent: { id: table.id, part: 'row', column: 'column' } },
    label: { text: 'column', textAlign: 'left', strokeColor: '#1e1e1e', fontSize: 14, fontFamily: 3 }
  }] as Parameters<typeof convertToExcalidrawElements>[0])
  const grown = elements.map((e) => (e.id === table.card.id ? touch(e, { height: e.height + height }) : e))
  return [...grown, row!, text!].filter(Boolean)
}

// The last row goes with its text; an arrow that was joined to it is left loose where it was, not deleted.
export function withLastRowRemoved(elements: readonly ExcalidrawElement[], table: Table): ExcalidrawElement[] {
  const last = table.rows.at(-1)
  if (!last) return [...elements]
  return elements.map((e) => {
    if (e.id === last.id || (e.type === 'text' && e.containerId === last.id)) return touch(e, { isDeleted: true })
    if (e.id === table.card.id) return touch(e, { height: e.height - last.height })
    if (e.type === 'arrow') {
      const start = e.startBinding?.elementId === last.id
      const end = e.endBinding?.elementId === last.id
      return start || end ? touch(e, { ...(start ? { startBinding: null } : {}), ...(end ? { endBinding: null } : {}) }) : e
    }
    return e
  })
}
