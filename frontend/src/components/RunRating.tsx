import { useEffect, useRef, useState } from 'react'
import { sameScene, scenePicture } from '../utils/scenePicture'
import type { SceneCopy } from '../utils/scenePicture'

export interface RatedRun {
  id: string
  url: string
  request: string
  reply: string
  model: string
  before: SceneCopy | null
  after: SceneCopy | null
}

const MAX_COMMENT_CHARS = 2000
type Pictures = { before: string | null; after: string | null }

// A thumb sends the rating and the model's name at once. Words and pictures of the user's own go only with Send details,
// under the same runId, so a host keeps one rating for the run.
export function RunRating({ run }: { run: RatedRun }): JSX.Element {
  const [rating, setRating] = useState<'up' | 'down' | null>(null)
  const [comment, setComment] = useState('')
  const [withText, setWithText] = useState(true)
  const [withPictures, setWithPictures] = useState(false)
  const [pictures, setPictures] = useState<Pictures | null>(null)
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'detailed'>('idle')
  const [error, setError] = useState('')
  const panel = useRef<HTMLDivElement>(null)
  // The panel opens at the foot of a short, scrolling log: without this, Send details is out of sight on a phone.
  useEffect(() => { if (rating) panel.current?.scrollIntoView({ block: 'end' }) }, [rating, withPictures, pictures, error])
  const known = run.before !== null && run.after !== null
  const changed = known && !sameScene(run.before!, run.after!)

  useEffect(() => {
    if (!withPictures || pictures || !run.before || !run.after) return
    let gone = false
    Promise.all([scenePicture(run.before), scenePicture(run.after)])
      .then(([before, after]) => { if (!gone) setPictures({ before, after }) })
      .catch((failure: Error) => { if (!gone) { setWithPictures(false); setError(`Could not draw the pictures: ${failure.message}`) } })
    return () => { gone = true }
  }, [withPictures])

  const send = async (value: 'up' | 'down', details: boolean): Promise<void> => {
    const previous = rating
    setRating(value)
    setState('sending')
    setError('')
    try {
      const response = await fetch(run.url, {
        method: 'POST',
        // As for feedback: a sign-in page answering 200 must not pass for received.
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          runId: run.id,
          rating: value,
          model: run.model,
          ...(details && comment.trim() ? { comment: comment.trim() } : {}),
          ...(details && withText ? { request: run.request, reply: run.reply } : {}),
          ...(details && withPictures && pictures ? pictures : {})
        })
      })
      if (!response.ok) {
        const data = await response.json().catch(() => null) as { error?: string } | null
        throw new Error(data?.error ?? `HTTP ${response.status}`)
      }
      setState(details ? 'detailed' : 'sent')
    } catch (failure) {
      // The host still has whatever it took before.
      setRating(previous)
      setState(previous ? 'sent' : 'idle')
      setError(`Could not send: ${(failure as Error).message}`)
    }
  }

  if (state === 'detailed') return <div className="ai-rating" role="status">Details sent. Thank you.</div>

  const thumb = (value: 'up' | 'down', icon: string, label: string): JSX.Element => (
    <button className="btn-secondary" aria-label={label} title={`${label}: sends your rating and the model’s name`} aria-pressed={rating === value} disabled={state === 'sending'} onClick={() => { if (rating !== value) void send(value, false) }}>{icon}</button>
  )

  return (
    <div ref={panel} className="ai-rating" role="group" aria-label="Rate this run">
      <div className="ai-rating-thumbs"><span>Rate this run</span>{thumb('up', '👍', 'Good')}{thumb('down', '👎', 'Bad')}</div>
      {rating && state === 'sent' && <p role="status">Rating sent. Add details if you like.</p>}
      {rating && (
        <>
          <textarea aria-label="Comment (optional)" placeholder="Comment (optional)" rows={2} maxLength={MAX_COMMENT_CHARS} value={comment} onChange={(event) => setComment(event.target.value)} />
          <label><input type="checkbox" checked={withText} onChange={(event) => setWithText(event.target.checked)} /> Include my message and the reply</label>
          {changed
            ? <label><input type="checkbox" checked={withPictures} onChange={(event) => { setWithPictures(event.target.checked); setError('') }} /> Include pictures of the canvas before and after</label>
            : <p>{known ? 'This run changed nothing on the canvas, so there are no pictures to add.' : 'Pictures of the canvas are not available for this run.'}</p>}
          {withPictures && (pictures
            ? <div className="ai-rating-pictures">
                {(['before', 'after'] as const).map((side) => (
                  <figure key={side}>
                    {pictures[side] ? <img src={`data:image/png;base64,${pictures[side]}`} alt={`Canvas ${side} the run`} /> : <span>Empty</span>}
                    <figcaption>{side === 'before' ? 'Before' : 'After'}</figcaption>
                  </figure>
                ))}
              </div>
            : <p>Drawing the pictures…</p>)}
          <p>Send details also gives whoever runs this server your comment and what is ticked.</p>
          <button className="btn-primary" disabled={state === 'sending' || (withPictures && !pictures)} onClick={() => void send(rating, true)}>Send details</button>
        </>
      )}
      {error && <p className="dialog-error" role="alert">{error}</p>}
    </div>
  )
}
