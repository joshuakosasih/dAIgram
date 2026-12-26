import { useEffect, useState } from 'react'

export interface FrameChoice { id: string; name: string }

const BACKGROUNDS = [['White', '#ffffff'], ['Gray', '#e9ecef'], ['Yellow', '#ffec99'], ['Green', '#b2f2bb'], ['Blue', '#a5d8ff'], ['Red', '#ffc9c9']] as const

interface Props {
  /** The element the actions are for (the box, not its label). */
  id: string
  link: string | null
  frames: FrameChoice[]
  locked: boolean
  /** Shown as sections of the editor's format panel, rather than as a card of its own. */
  inPanel: boolean
  /** A shape can carry a subtext (its text, empty for none); a text can have a background. The other is undefined. */
  subtext?: string
  /** A text background's colour, null for a text with none. */
  background?: string | null
  /** The canvas's own colour, the first choice of background. */
  canvasFill: string
  described: boolean
  onDescribe: () => void
  onCopyLink: () => void
  onSetLink: (link: string | null) => void
  onSubtext: (text: string) => void
  onBackground: (on: boolean, fill?: string) => void
}

/** A smaller line of text under a shape's label: typed here, and set when Enter is pressed or the field is left; empty takes it away. */
function SubtextField({ value, onCommit }: { value: string; onCommit: (text: string) => void }): JSX.Element {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  const commit = (): void => { if (draft.trim() !== value) onCommit(draft) }
  return (
    <input
      className="subtext-field"
      value={draft}
      placeholder="Subtext, under the label"
      aria-label="Subtext"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); commit() } }}
    />
  )
}

export function ElementActions({ id, link, frames, locked, inPanel, subtext, background, canvasFill, described, onDescribe, onCopyLink, onSetLink, onSubtext, onBackground }: Props): JSX.Element {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(link ?? '')
  const [copied, setCopied] = useState(false)
  const [problem, setProblem] = useState('')
  useEffect(() => { setEditing(false); setValue(link ?? ''); setProblem('') }, [id, link])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])

  const save = (): void => {
    const text = value.trim()
    if (text) {
      try { new URL(text, window.location.href) } catch { setProblem('That is not a link'); return }
    }
    onSetLink(text || null)
    setEditing(false)
  }

  const linkRow = (
    <>
      <button className="btn-secondary" onClick={() => { onCopyLink(); setCopied(true) }} title="Copy a link that jumps to this element">{copied ? 'Copied' : 'Copy link to this'}</button>
      {!locked && <button className={editing ? 'btn-primary' : 'btn-secondary'} onClick={() => setEditing((open) => !open)} aria-expanded={editing} title="Make this element jump somewhere on Ctrl or Cmd and a click">{link ? 'Change link' : 'Set link'}</button>}
      {editing && (
        <form className="element-link-form" onSubmit={(event) => { event.preventDefault(); save() }}>
          <input value={value} onChange={(event) => { setValue(event.target.value); setProblem('') }} placeholder="Paste a link" aria-label="Link" autoFocus />
          <select value="" onChange={(event) => { if (event.target.value) { setValue(`${window.location.origin}${window.location.pathname}?element=${event.target.value}`); setProblem('') } }} aria-label="Link to a frame">
            <option value="">Or a frame…</option>
            {frames.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
          {problem && <span className="dialog-error" role="alert">{problem}</span>}
          <span className="element-link-buttons">
            <button type="submit" className="btn-primary">Save</button>
            {link && <button type="button" className="btn-secondary" onClick={() => { onSetLink(null); setEditing(false) }}>Remove</button>}
          </span>
        </form>
      )}
    </>
  )
  const hasText = !locked && (subtext !== undefined || background !== undefined)
  const textRow = hasText && (
    <>
      {subtext !== undefined && <SubtextField key={id} value={subtext} onCommit={onSubtext} />}
      {background !== undefined && (
        <label className="element-toggle" title="Fill a box behind the text, so it can be read over anything">
          <input type="checkbox" checked={background !== null} onChange={(event) => onBackground(event.target.checked)} /> Text background
        </label>
      )}
      {typeof background === 'string' && (
        <div className="element-fills" role="group" aria-label="Background colour">
          {([['Canvas colour', canvasFill], ...BACKGROUNDS.filter(([, fill]) => fill !== canvasFill)] as const).map(([name, fill]) => (
            <button key={name} style={{ background: fill }} aria-label={name} title={name} aria-pressed={background === fill} onClick={() => onBackground(true, fill)} />
          ))}
        </div>
      )}
    </>
  )

  return (
    <div className={`element-actions${inPanel ? ' in-panel' : ''}`} role="group" aria-label="Element actions">
      {(described || !locked) && <button className="btn-secondary" onClick={onDescribe}>{described ? (locked ? 'Read description' : 'Edit description') : 'Add description'}</button>}
      {inPanel && <h3 aria-hidden="true">Link</h3>}
      {linkRow}
      {hasText && inPanel && <h3 aria-hidden="true">Text</h3>}
      {textRow}
    </div>
  )
}
