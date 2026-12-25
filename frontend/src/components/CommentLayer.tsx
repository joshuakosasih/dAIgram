import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { placeBubble, pinPoint } from '../utils/comments'
import type { CanvasComment, Point, Rect } from '../utils/comments'

export interface CommentDraft {
  point: Point
  anchorElementId?: string
}

interface Props {
  comments: CanvasComment[]
  anchors: Map<string, Point & { width: number; height: number }>
  toScreen: (point: Point) => Point
  openId: string | null
  draft: CommentDraft | null
  showResolved: boolean
  onOpen: (id: string | null) => void
  onCreate: (text: string) => void
  onCancelDraft: () => void
  onReply: (id: string, text: string) => void
  onResolve: (id: string) => void
  onReopen: (id: string) => void
  onDelete: (id: string) => void
  onAskAi: (id: string | null) => void
}

function Composer({ label, submit, onCancel, autoFocus }: {
  label: string
  submit: (text: string) => void
  onCancel?: () => void
  autoFocus?: boolean
}): JSX.Element {
  const [text, setText] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { if (autoFocus) input.current?.focus() }, [autoFocus])
  const send = (): void => {
    const value = text.trim()
    if (!value) return
    submit(value)
    setText('')
  }
  return (
    <div className="comment-composer">
      <textarea
        ref={input}
        value={text}
        rows={2}
        placeholder={label}
        aria-label={label}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') { event.preventDefault(); onCancel?.() }
          else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send() }
        }}
      />
      <button className="btn-primary" onClick={send} disabled={!text.trim()}>Send</button>
    </div>
  )
}

function Bubble({ pin, bounds, avoid, obstacles, label, children }: {
  pin: Point
  bounds: { width: number; height: number }
  avoid: Point[]
  obstacles: Rect[]
  label: string
  children: React.ReactNode
}): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 300, height: 200 })
  // The thread grows with each message, so measure after every render.
  useLayoutEffect(() => {
    const el = ref.current
    if (el && (el.offsetWidth !== size.width || el.offsetHeight !== size.height)) {
      setSize({ width: el.offsetWidth, height: el.offsetHeight })
    }
  })
  const place = placeBubble(pin, size, bounds, avoid, obstacles)
  return (
    <div
      ref={ref}
      className={`comment-bubble side-${place.side}`}
      role="dialog"
      aria-label={label}
      style={{ left: place.left, top: place.top, ['--tail' as string]: `${place.tail}px` }}
    >
      {children}
    </div>
  )
}

// A comment keeps the number it was given; one from before numbers were kept is counted in order.
function numberComments(comments: CanvasComment[]): { numbered: CanvasComment[]; number: (id: string) => number } {
  const numbered = [...comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  const numbers = new Map(numbered.map((c, index) => [c.id, c.number ?? index + 1]))
  return { numbered, number: (id) => numbers.get(id)! }
}

export function CommentLayer(props: Props): JSX.Element {
  const { comments, anchors, toScreen, openId, draft, showResolved } = props
  const layer = useRef<HTMLDivElement>(null)
  const thread = useRef<HTMLDivElement>(null)
  const [bounds, setBounds] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const el = layer.current
    if (!el) return
    const measure = (): void => setBounds({ width: el.clientWidth, height: el.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const { numbered, number } = numberComments(comments)
  const screenOf = (c: CanvasComment): Point => toScreen(pinPoint(c, c.anchorElementId ? anchors.get(c.anchorElementId) : undefined))
  const commentedRect = (c: CanvasComment): Rect[] => {
    const anchor = c.anchorElementId ? anchors.get(c.anchorElementId) : undefined
    if (!anchor) return []
    const from = toScreen(anchor)
    const to = toScreen({ x: anchor.x + anchor.width, y: anchor.y + anchor.height })
    return [{ left: from.x, top: from.y, right: to.x, bottom: to.y }]
  }
  const visible = numbered.filter((c) => c.status === 'open' || showResolved || c.id === openId)
  const open = comments.find((c) => c.id === openId)
  // A reply just written is the last one in the thread: show it, not wherever the thread was scrolled to.
  useEffect(() => { if (thread.current) thread.current.scrollTop = thread.current.scrollHeight }, [open?.id, open?.messages.length])

  return (
    <div className="comment-layer" ref={layer}>
      {visible.map((c) => {
        const at = screenOf(c)
        return (
          <button
            key={c.id}
            className={`comment-pin ${c.status} ${c.id === openId ? 'selected' : ''}`}
            style={{ left: at.x, top: at.y }}
            aria-label={`Comment ${number(c.id)}${c.status === 'resolved' ? ' (resolved)' : ''}`}
            onClick={() => props.onOpen(c.id === openId ? null : c.id)}
          >
            {c.status === 'resolved' ? '✓' : number(c.id)}
          </button>
        )
      })}

      {draft && (() => {
        const at = toScreen(draft.point)
        return (
          <>
            <span className="comment-pin draft" style={{ left: at.x, top: at.y }} />
            <Bubble pin={at} bounds={bounds} avoid={visible.map(screenOf)} obstacles={[]} label="New comment">
              <Composer label="Write a comment" autoFocus submit={props.onCreate} onCancel={props.onCancelDraft} />
            </Bubble>
          </>
        )
      })()}

      {open && !draft && (
        <Bubble
          pin={screenOf(open)}
          bounds={bounds}
          avoid={visible.filter((c) => c.id !== open.id).map(screenOf)}
          obstacles={commentedRect(open)}
          label={`Comment ${number(open.id)}`}
        >
          <div className="comment-thread" ref={thread}>
            {open.messages.map((m, i) => (
              <div key={i} className={`comment-message ${m.from}`}>
                <span className="comment-author">{m.from === 'agent' ? 'Agent' : 'You'}</span>
                <span className="comment-text">{m.text}</span>
              </div>
            ))}
          </div>
          <Composer label="Reply" submit={(text) => props.onReply(open.id, text)} onCancel={() => props.onOpen(null)} />
          <div className="comment-actions">
            {open.status === 'open'
              ? <button className="btn-secondary" onClick={() => props.onResolve(open.id)}>Resolve</button>
              : <button className="btn-secondary" onClick={() => props.onReopen(open.id)}>Reopen</button>}
            {open.status === 'open' && <button className="btn-primary" onClick={() => props.onAskAi(open.id)}>Ask AI</button>}
            <button className="btn-secondary" onClick={() => props.onDelete(open.id)}>Delete</button>
          </div>
        </Bubble>
      )}
    </div>
  )
}

type PanelProps = Pick<Props, 'comments' | 'showResolved' | 'onOpen' | 'onAskAi'> & {
  onShowResolved: (show: boolean) => void
  onCopyPrompt: () => void
  rightClickComments: boolean
  hasMouse: boolean
}

export function CommentPanel(props: PanelProps): JSX.Element {
  const { comments, showResolved } = props
  const { numbered, number } = numberComments(comments)
  return (
    <aside className="comment-panel" aria-label="Comments">
      <div className="comment-panel-head">
        <strong>Comments</strong>
        <label>
          <input type="checkbox" checked={showResolved} onChange={(event) => props.onShowResolved(event.target.checked)} /> Resolved
        </label>
      </div>
      <button className="btn-primary" onClick={() => props.onAskAi(null)} disabled={!comments.some((c) => c.status === 'open')}>
        Ask AI to process
      </button>
      <button className="btn-secondary" onClick={props.onCopyPrompt} disabled={!comments.some((c) => c.status === 'open')}>
        Copy for your agent
      </button>
      <ul>
        {numbered.filter((c) => c.status === 'open' || showResolved).map((c) => (
          <li key={c.id}>
            <button className={`comment-item ${c.status}`} onClick={() => props.onOpen(c.id)}>
              <span className="comment-item-number">{c.status === 'resolved' ? '✓' : number(c.id)}</span>
              <span className="comment-item-text">{c.messages[0]?.text}</span>
            </button>
          </li>
        ))}
        {comments.length === 0 && <li className="comment-empty">{props.hasMouse ? `${props.rightClickComments ? 'Right-click' : 'Ctrl+right-click (Cmd on a Mac)'} the canvas to leave one.` : 'No comments yet. Adding one takes a mouse.'}</li>}
      </ul>
    </aside>
  )
}
