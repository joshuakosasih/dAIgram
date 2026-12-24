import { useEffect, useRef, useState } from 'react'
import { listFramesOf } from '../utils/canvasesClient'
import { MAX_FRAME_NAME } from '../utils/frames'
import type { Frame } from '../utils/frames'

export interface FrameListProps {
  frames: Frame[]
  activeId: string | null
  openComments: Map<string, number>
  renamingId: string | null
  onSelect: (id: string) => void
  onReorder: (id: string, targetId: string) => void
  onStartRename: (id: string | null) => void
  onRename: (id: string, name: string) => void
  onFit: (id: string) => void
  onDelete: (id: string) => void
  onAdd: () => void
  canMakeFrame: boolean
  onMakeFromSelection: () => void
  /** Frames to go to, with nothing that changes them. */
  readOnly?: boolean
}

function NameInput({ initial, commit, cancel }: { initial: string; commit: (name: string) => void; cancel: () => void }): JSX.Element {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { input.current?.select() }, [])
  return (
    <input
      ref={input}
      className="frame-name-input"
      aria-label="Frame name"
      defaultValue={initial}
      maxLength={MAX_FRAME_NAME}
      autoFocus
      onBlur={(event) => commit(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit(event.currentTarget.value)
        else if (event.key === 'Escape') cancel()
      }}
    />
  )
}

/** The frames of the open canvas, in order: click one to go there, drag one to move it in the order. */
export function FrameList(props: FrameListProps): JSX.Element {
  const { frames, activeId, openComments, renamingId, readOnly } = props
  const [menuId, setMenuId] = useState<string | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)
  const [overId, setOverId] = useState<string | null>(null)

  return (
    <ul className="frame-list" role="tree" aria-label="Frames">
      {frames.map((frame) => (
        <li key={frame.id} role="none">
          {renamingId === frame.id ? (
            <NameInput initial={frame.name} commit={(name) => props.onRename(frame.id, name)} cancel={() => props.onStartRename(null)} />
          ) : (
            <div className={`frame-row${frame.id === activeId ? ' active' : ''}${overId === frame.id && dragId !== frame.id ? ' drop' : ''}`}>
              <button
                role="treeitem"
                aria-selected={frame.id === activeId}
                title={frame.name}
                className="frame-name"
                draggable={!readOnly}
                onDragStart={(event) => { event.dataTransfer.setData('text/plain', frame.id); setDragId(frame.id) }}
                onDragOver={(event) => { if (dragId) { event.preventDefault(); setOverId(frame.id) } }}
                onDrop={(event) => { event.preventDefault(); if (dragId) props.onReorder(dragId, frame.id) }}
                onDragEnd={() => { setDragId(null); setOverId(null) }}
                onClick={() => props.onSelect(frame.id)}
                onDoubleClick={readOnly ? undefined : () => props.onStartRename(frame.id)}
                onContextMenu={readOnly ? undefined : (event) => { event.preventDefault(); setMenuId(menuId === frame.id ? null : frame.id) }}
              >
                <span className="frame-label">{frame.name}</span>
                {(openComments.get(frame.id) ?? 0) > 0 && (
                  <span className="frame-comments" aria-label={`${openComments.get(frame.id)} open comments`}>{openComments.get(frame.id)}</span>
                )}
              </button>
              {!readOnly && <button className="canvas-more" aria-label={`Actions for ${frame.name}`} onClick={() => setMenuId(menuId === frame.id ? null : frame.id)}>⋯</button>}
            </div>
          )}
          {menuId === frame.id && (
            <div className="canvas-menu" role="menu">
              <button role="menuitem" onClick={() => { props.onStartRename(frame.id); setMenuId(null) }}>Rename</button>
              <button role="menuitem" onClick={() => { props.onFit(frame.id); setMenuId(null) }}>Fit frame to content</button>
              <button role="menuitem" onClick={() => { props.onDelete(frame.id); setMenuId(null) }}>Delete frame</button>
            </div>
          )}
        </li>
      ))}
      {!readOnly && (
        <li role="none" className="frame-actions">
          <button className="frame-add" onClick={props.onAdd} aria-label="Add frame">+ Frame</button>
          {props.canMakeFrame && <button className="frame-add" onClick={props.onMakeFromSelection}>Make frame from selection</button>}
        </li>
      )}
    </ul>
  )
}

/** The frames of a canvas that is not open, read when its row is opened; a click goes to the canvas and the frame. */
export function OtherFrames({ canvasId, onGo }: { canvasId: string; onGo: (frameId: string) => void }): JSX.Element {
  const [frames, setFrames] = useState<Frame[] | null>(null)
  useEffect(() => {
    let current = true
    listFramesOf(canvasId).then((list) => { if (current) setFrames(list) }, () => { if (current) setFrames([]) })
    return () => { current = false }
  }, [canvasId])
  if (!frames) return <div className="frame-list-note">Loading…</div>
  if (frames.length === 0) return <div className="frame-list-note">No frames</div>
  return (
    <ul className="frame-list" role="tree" aria-label={`Frames of ${canvasId}`}>
      {frames.map((frame) => (
        <li key={frame.id} role="none">
          <div className="frame-row"><button role="treeitem" className="frame-name" onClick={() => onGo(frame.id)}><span className="frame-label">{frame.name}</span></button></div>
        </li>
      ))}
    </ul>
  )
}
