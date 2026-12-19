interface Props {
  hasFrames: boolean
  canMakeFrame: boolean
  dim: boolean
  onAdd: () => void
  onMakeFromSelection: () => void
  onToggleDim: () => void
}

/** What is done to frames from the canvas; the frames themselves are listed in the side panel. */
export function FrameBar({ hasFrames, canMakeFrame, dim, onAdd, onMakeFromSelection, onToggleDim }: Props): JSX.Element {
  return (
    <div className="frames-bar" role="toolbar" aria-label="Frames">
      <button className="frame-add" onClick={onAdd} aria-label="Add frame">+ Frame</button>
      {canMakeFrame && <button className="frame-add" onClick={onMakeFromSelection}>Make frame from selection</button>}
      {hasFrames && (
        <button className={`frame-focus ${dim ? 'on' : ''}`} aria-pressed={dim} onClick={onToggleDim} title="Dim everything outside the current frame">
          Focus
        </button>
      )}
    </div>
  )
}
