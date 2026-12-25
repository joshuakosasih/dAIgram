import { useEffect, useRef, useState } from 'react'
import { createCanvas, deleteCanvas, duplicateCanvas, listCanvases, moveCanvas, renameCanvas } from '../utils/canvasesClient'
import { FrameList, OtherFrames } from './FrameList'
import type { FrameListProps } from './FrameList'
import type { CanvasInfo } from '../utils/canvasesClient'

interface Props {
  currentId: string
  /** Only the open canvas's frames: the others are not this viewer's to list. */
  readOnly: boolean
  frames: FrameListProps
  onHide: () => void
  onList: (canvases: CanvasInfo[]) => void
  onSwitch: (id: string, frameId?: string) => void
}

const CLOSED_KEY = 'daigram-closed-folders'

const readClosed = (): string[] => {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(CLOSED_KEY) ?? '[]')
    return Array.isArray(saved) ? saved.filter((name): name is string => typeof name === 'string') : []
  } catch {
    return []
  }
}

export function CanvasPanel({ currentId, readOnly, frames, onHide, onList, onSwitch: open }: Props): JSX.Element {
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [canvases, setCanvases] = useState<CanvasInfo[]>([])
  const [error, setError] = useState('')
  const [menuId, setMenuId] = useState<string | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [creating, setCreating] = useState(false)
  const [creatingNow, setCreatingNow] = useState(false)
  const [movingId, setMovingId] = useState<string | null>(null)
  const [newFolder, setNewFolder] = useState<string | null>(null)
  const [addingFolder, setAddingFolder] = useState(false)
  const [closed, setClosed] = useState(() => new Set(readClosed()))

  const saveClosed = (next: Set<string>): void => {
    setClosed(next)
    try { localStorage.setItem(CLOSED_KEY, JSON.stringify([...next])) } catch { /* storage may be off */ }
  }
  const openMenu = (id: string | null): void => { setMenuId(id); setMovingId(null); setNewFolder(null) }

  // The open canvas is shown when the panel appears, even in a folder that was closed.
  const revealed = useRef(false)
  useEffect(() => {
    if (revealed.current || canvases.length === 0) return
    revealed.current = true
    const folder = canvases.find((canvas) => canvas.id === currentId)?.folder
    if (folder && closed.has(folder)) saveClosed(new Set([...closed].filter((name) => name !== folder)))
  }, [canvases])

  const refresh = (): void => {
    listCanvases().then((list) => { setCanvases(list); setError(''); onList(list) }).catch((e: Error) => setError(e.message))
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

  // A folder is only a canvas's field, so a new one starts with a canvas in it.
  const createFolder = (): Promise<void> => run(async () => {
    if (!draft.trim() || creatingNow) return
    setCreatingNow(true)
    try {
      const { id } = await createCanvas('Untitled')
      // A canvas that never reached the folder would sit unseen, one more for each retry.
      await moveCanvas(id, draft.trim()).catch(async (e) => { await deleteCanvas(id).catch(() => {}); throw e })
      if (closed.has(draft.trim())) saveClosed(new Set([...closed].filter((name) => name !== draft.trim())))
      open(id)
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
    else { openMenu(null); refresh() }
  })

  const move = (id: string, folder: string): Promise<void> => run(async () => {
    await moveCanvas(id, folder)
    // Where it went has to be visible.
    if (closed.has(folder.trim())) saveClosed(new Set([...closed].filter((name) => name !== folder.trim())))
    openMenu(null)
    refresh()
  })

  const folders = [...new Set(canvases.flatMap((canvas) => canvas.folder ?? []))].sort((a, b) => a.localeCompare(b))

  const folderChoices = (canvas: CanvasInfo): JSX.Element => (
    <>
      {folders.filter((name) => name !== canvas.folder).map((name) => <button key={name} onClick={() => void move(canvas.id, name)}>{name}</button>)}
      {newFolder === null ? (
        <button onClick={() => setNewFolder('')}>New folder…</button>
      ) : (
        <input
          className="canvas-input"
          aria-label="New folder name"
          placeholder="Name, then Enter"
          maxLength={80}
          autoFocus
          value={newFolder}
          onChange={(e) => setNewFolder(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && newFolder.trim()) void move(canvas.id, newFolder); if (e.key === 'Escape') setNewFolder(null) }}
          onBlur={() => setNewFolder(null)}
        />
      )}
      {canvas.folder && <button onClick={() => void move(canvas.id, '')}>No folder</button>}
    </>
  )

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

  const item = (canvas: CanvasInfo): JSX.Element => (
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
        <div
          className={`canvas-row${canvas.id === currentId ? ' current' : ''}`}
          onContextMenu={(e) => { e.preventDefault(); openMenu(canvas.id) }}
        >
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
          <button className="canvas-more" aria-label={`Actions for ${canvas.name}`} onClick={() => openMenu(menuId === canvas.id ? null : canvas.id)}>⋯</button>
        </div>
      )}
      {canvas.id === currentId && <FrameList {...frames} />}
      {canvas.id !== currentId && expanded.has(canvas.id) && <OtherFrames canvasId={canvas.id} onGo={(frameId) => open(canvas.id, frameId)} />}
      {menuId === canvas.id && (
        <div className="canvas-menu">
          <button onClick={() => { setDraft(canvas.name); setRenamingId(canvas.id); openMenu(null) }}>Rename</button>
          <button onClick={() => void run(async () => open((await duplicateCanvas(canvas.id)).id))}>Duplicate</button>
          <button aria-expanded={movingId === canvas.id} onClick={() => { setMovingId(movingId === canvas.id ? null : canvas.id); setNewFolder(null) }}>Move to folder {movingId === canvas.id ? '▾' : '▸'}</button>
          {movingId === canvas.id && <div className="canvas-folder-choices">{folderChoices(canvas)}</div>}
          {canvas.id !== 'main' && <button onClick={() => void remove(canvas)}>Delete</button>}
        </div>
      )}
    </li>
  )

  return (
    <aside className="canvas-panel" aria-label="Canvases">
      {head}
      <ul className="canvas-list">
        {canvases.filter((canvas) => !canvas.folder).map(item)}
        {folders.map((folder) => (
          <li key={`folder:${folder}`}>
            <button
              className="canvas-folder"
              aria-expanded={!closed.has(folder)}
              onClick={() => { const next = new Set(closed); if (!next.delete(folder)) next.add(folder); saveClosed(next) }}
            >
              {closed.has(folder) ? '▸' : '▾'}
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M1 4a1 1 0 0 1 1-1h4l2 2h6a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1z" fill="#ffd43b" stroke="#e67700" /></svg>
              <span>{folder}</span>
            </button>
            {!closed.has(folder) && <ul className="canvas-list canvas-folder-list">{canvases.filter((canvas) => canvas.folder === folder).map(item)}</ul>}
          </li>
        ))}
      </ul>
      {error && <div className="canvas-error" role="alert">{error}</div>}
      {creating || addingFolder ? (
        <input
          className="canvas-input"
          aria-label={addingFolder ? 'New folder name' : 'New canvas name'}
          placeholder={addingFolder ? 'Folder name, then Enter' : 'Name, then Enter'}
          maxLength={80}
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void (addingFolder ? createFolder() : create()); if (e.key === 'Escape') { setCreating(false); setAddingFolder(false) } }}
          onBlur={() => { setCreating(false); setAddingFolder(false) }}
        />
      ) : (
        <div className="canvas-adds">
          <button className="btn-secondary canvas-new" onClick={() => { setDraft(''); setCreating(true) }}>+ New canvas</button>
          <button className="btn-secondary canvas-new" onClick={() => { setDraft(''); setAddingFolder(true) }} title="Start a folder, with a new canvas in it">+ New folder</button>
        </div>
      )}
    </aside>
  )
}
