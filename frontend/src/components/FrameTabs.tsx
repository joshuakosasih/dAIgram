import React, { useEffect, useRef, useState } from 'react'
import { MAX_FRAME_NAME } from '../utils/frames'
import type { Frame } from '../utils/frames'

interface Props {
  frames: Frame[]
  activeId: string | null
  openComments: Map<string, number>
  renamingId: string | null
  canMakeFrame: boolean
  dim: boolean
  onSelect: (id: string) => void
  onReorder: (id: string, targetId: string) => void
  onAdd: () => void
  onMakeFromSelection: () => void
  onStartRename: (id: string | null) => void
  onRename: (id: string, name: string) => void
  onFit: (id: string) => void
  onDelete: (id: string) => void
  onToggleDim: () => void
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

export function FrameTabs(props: Props): JSX.Element {
  const { frames, activeId, openComments, renamingId } = props
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)
  const [overId, setOverId] = useState<string | null>(null)
  useEffect(() => {
    if (!menu) return
    const close = (): void => setMenu(null)
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', close)
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', close) }
  }, [menu])

  return (
    <div className="frames-bar" role="tablist" aria-label="Frames">
      {frames.map((frame) => (
        renamingId === frame.id
          ? <NameInput key={frame.id} initial={frame.name} commit={(name) => props.onRename(frame.id, name)} cancel={() => props.onStartRename(null)} />
          : (
            <button
              key={frame.id}
              role="tab"
              aria-selected={frame.id === activeId}
              title={frame.name}
              className={`frame-tab ${frame.id === activeId ? 'active' : ''} ${overId === frame.id && dragId !== frame.id ? 'drop' : ''}`}
              draggable
              onDragStart={(event) => { event.dataTransfer.setData('text/plain', frame.id); setDragId(frame.id) }}
              onDragOver={(event) => { if (dragId) { event.preventDefault(); setOverId(frame.id) } }}
              onDrop={(event) => { event.preventDefault(); if (dragId) props.onReorder(dragId, frame.id) }}
              onDragEnd={() => { setDragId(null); setOverId(null) }}
              onClick={() => props.onSelect(frame.id)}
              onDoubleClick={() => props.onStartRename(frame.id)}
              onContextMenu={(event) => { event.preventDefault(); setMenu({ id: frame.id, x: event.clientX, y: event.clientY }) }}
            >
              <span className="frame-tab-name">{frame.name}</span>
              {(openComments.get(frame.id) ?? 0) > 0 && (
                <span className="frame-comments" aria-label={`${openComments.get(frame.id)} open comments`}>{openComments.get(frame.id)}</span>
              )}
            </button>
          )
      ))}
      <button className="frame-add" onClick={props.onAdd} aria-label="Add frame">+ Frame</button>
      {props.canMakeFrame && <button className="frame-add" onClick={props.onMakeFromSelection}>Make frame from selection</button>}
      {frames.length > 0 && (
        <button className={`frame-focus ${props.dim ? 'on' : ''}`} aria-pressed={props.dim} onClick={props.onToggleDim} title="Dim everything outside the current frame">
          Focus
        </button>
      )}
      {menu && (
        <div className="frame-menu" role="menu" style={{ left: Math.min(menu.x, window.innerWidth - 200), bottom: window.innerHeight - menu.y }} onPointerDown={(event) => event.stopPropagation()}>
          <button role="menuitem" onClick={() => { props.onStartRename(menu.id); setMenu(null) }}>Rename</button>
          <button role="menuitem" onClick={() => { props.onFit(menu.id); setMenu(null) }}>Fit frame to content</button>
          <button role="menuitem" onClick={() => { props.onDelete(menu.id); setMenu(null) }}>Delete frame</button>
        </div>
      )}
    </div>
  )
}
