import { useEffect, useState } from 'react'
import { createCanvas, deleteCanvas, duplicateCanvas, listCanvases, renameCanvas } from '../utils/canvasesClient'
import { FrameList, OtherFrames } from './FrameList'
import type { FrameListProps } from './FrameList'
import type { CanvasInfo } from '../utils/canvasesClient'

interface Props {
  currentId: string
  /** Only the open canvas's frames: the others are not this viewer's to list. */
  readOnly: boolean
  frames: FrameListProps
  onHide: () => void
  onSwitch: (id: string, frameId?: string) => void
}

export function CanvasPanel({ currentId, readOnly, frames, onHide, onSwitch: open }: Props): JSX.Element {
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [canvases, setCanvases] = useState<CanvasInfo[]>([])
  const [error, setError] = useState('')
  const [menuId, setMenuId] = useState<string | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [creating, setCreating] = useState(false)
  const [creatingNow, setCreatingNow] = useState(false)

  const refresh = (): void => {
    listCanvases().then((list) => { setCanvases(list); setError('') }).catch((e: Error) => setError(e.message))
  }
  useEffect(() => { if (!readOnly) refresh() }, [])

  const run = async (action: () => Promise<void>): Promise<void> => {
    try {
      await action()
      setError('')
    } catch (e) {
      setError((e as Error).message)
    }
  }

  // A second Enter before the switch would make a second canvas.
  const create = (): Promise<void> => run(async () => {
    if (!draft.trim() || creatingNow) return
    setCreatingNow(true)
    try {
      open((await createCanvas(draft.trim())).id)
    } catch (e) {
      setCreatingNow(false)
      throw e
    }
  })

  const rename = (id: string): Promise<void> => run(async () => {
    if (draft.trim()) await renameCanvas(id, draft.trim())
    setRenamingId(null)
    refresh()
  })

  const remove = (canvas: CanvasInfo): Promise<void> => run(async () => {
    if (!window.confirm(`Delete "${canvas.name}"? It is moved to the trash folder of the data directory, not erased.`)) return
    await deleteCanvas(canvas.id)
    if (canvas.id === currentId) open('main')
    else { setMenuId(null); refresh() }
  })

  const head = (
    <div className="canvas-panel-head">
      <span>{readOnly ? 'Frames' : 'Canvases'}</span>
      <button className="canvas-more" aria-label="Hide the canvases panel" onClick={onHide}>«</button>
    </div>
  )
  if (readOnly) {
    return (
      <aside className="canvas-panel" aria-label="Canvases">
        {head}
        <FrameList {...frames} readOnly />
      </aside>
    )
  }

  return (
    <aside className="canvas-panel" aria-label="Canvases">
      {head}
      <ul className="canvas-list">
        {canvases.map((canvas) => (
          <li key={canvas.id}>
            {renamingId === canvas.id ? (
              <input
                className="canvas-input"
                aria-label="Canvas name"
                autoFocus
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void rename(canvas.id); if (e.key === 'Escape') setRenamingId(null) }}
                onBlur={() => setRenamingId(null)}
              />
            ) : (
              <div className={`canvas-row${canvas.id === currentId ? ' current' : ''}`}>
                {canvas.id !== currentId && (
                  <button
                    className="canvas-more"
                    aria-label={`${expanded.has(canvas.id) ? 'Hide' : 'Show'} the frames of ${canvas.name}`}
                    aria-expanded={expanded.has(canvas.id)}
                    onClick={() => setExpanded((all) => { const next = new Set(all); if (!next.delete(canvas.id)) next.add(canvas.id); return next })}
                  >{expanded.has(canvas.id) ? '▾' : '▸'}</button>
                )}
                <button
                  className="canvas-name"
                  aria-current={canvas.id === currentId ? 'page' : undefined}
                  onClick={() => canvas.id !== currentId && open(canvas.id)}
                >{canvas.name}</button>
                <button className="canvas-more" aria-label={`Actions for ${canvas.name}`} onClick={() => setMenuId(menuId === canvas.id ? null : canvas.id)}>⋯</button>
              </div>
            )}
            {canvas.id === currentId && <FrameList {...frames} />}
            {canvas.id !== currentId && expanded.has(canvas.id) && <OtherFrames canvasId={canvas.id} onGo={(frameId) => open(canvas.id, frameId)} />}
            {menuId === canvas.id && (
              <div className="canvas-menu">
                <button onClick={() => { setDraft(canvas.name); setRenamingId(canvas.id); setMenuId(null) }}>Rename</button>
                <button onClick={() => void run(async () => open((await duplicateCanvas(canvas.id)).id))}>Duplicate</button>
                {canvas.id !== 'main' && <button onClick={() => void remove(canvas)}>Delete</button>}
              </div>
            )}
          </li>
        ))}
      </ul>
      {error && <div className="canvas-error" role="alert">{error}</div>}
      {creating ? (
        <input
          className="canvas-input"
          aria-label="New canvas name"
          placeholder="Name, then Enter"
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void create(); if (e.key === 'Escape') setCreating(false) }}
          onBlur={() => setCreating(false)}
        />
      ) : (
        <button className="btn-secondary canvas-new" onClick={() => { setDraft(''); setCreating(true) }}>+ New canvas</button>
      )}
    </aside>
  )
}
