import { useEffect, useRef, useState } from 'react'
import { fetchAiStatus, startRun, steerRun, stopRun, streamRun } from '../utils/aiClient'
import { dropHandedMessage, handedMessage } from '../utils/chatHandoff'
import type { AiEvent, AiStatus, Picture, StartedRun, Turn } from '../utils/aiClient'
import { RunRating } from './RunRating'
import type { RatedRun } from './RunRating'
import type { SceneCopy } from '../utils/scenePicture'
import { readPicture } from '../utils/picture'
import { loadOwn, loadSource, saveOwn, saveSource } from '../utils/aiSettings'
import type { OwnModel, Source } from '../utils/aiSettings'
import { AiConnect } from './AiConnect'
import { Markdown } from './Markdown'
import { canvasBaseOf } from '../utils/canvasPath'

interface Item {
  id: number
  kind: 'user' | 'assistant' | 'tool' | 'note' | 'error'
  text: string
  // Only that there was one: the picture itself goes with its message and is kept nowhere.
  picture?: boolean
  // Added while a run was under way.
  steer?: boolean
}

// What a later message says of an earlier one's picture, which the model no longer has.
const PICTURE_NOTE = '\n[A picture was attached to this message; it is not shown again.]'
const PICTURE_MESSAGE = 'Draw this picture as a diagram.'

interface Props {
  canvasId: string
  open: boolean
  activeFrame: { id: string; name: string } | null
  /** Something to run in the chat as soon as it can: a comment's "Ask AI". Each request has a new id. */
  request: { id: number; text: string } | null
  /** A copy of the canvas, or of one frame, for the pictures a rating can carry; null while it loads or updates wait. */
  scene: (frame?: string) => SceneCopy | null
  onClose: () => void
}

// These match the limits the server validates (src/ai/routes.ts); over them every message would be refused.
const MAX_TURN_CHARS = 4000
const MAX_HISTORY_TURNS = 40
const MAX_HISTORY_CHARS = 40000

// A reload would otherwise drop the chat. It is a per-viewer convenience, so storage may be unavailable and is only ever best-effort.
const chatKey = (canvasId: string): string => `daigram-ai-chat:${canvasId}`
const CHAT_TTL_MS = 12 * 60 * 60 * 1000
const MAX_STORED_ITEMS = 200

function loadChat(canvasId: string): Item[] {
  try {
    const saved = JSON.parse(window.localStorage.getItem(chatKey(canvasId)) || 'null')
    if (!saved || !Array.isArray(saved.items) || Date.now() - saved.savedAt > CHAT_TTL_MS) return []
    return saved.items.filter((item: Item) => Number.isInteger(item?.id) && typeof item.text === 'string')
  } catch { return [] }
}

function saveChat(canvasId: string, items: readonly Item[]): void {
  try {
    if (items.length === 0) window.localStorage.removeItem(chatKey(canvasId))
    else window.localStorage.setItem(chatKey(canvasId), JSON.stringify({ savedAt: Date.now(), items: items.slice(-MAX_STORED_ITEMS) }))
  } catch { /* quota or private mode: the chat just does not survive a reload */ }
}

// The model reads the canvas again each time, so only what was said is carried over, not the tool steps.
// Only answered messages count, in user/assistant pairs, so a failed or stopped message never leaves two
// user turns in a row, and the oldest pairs go first when the chat outgrows the limits.
function toTurns(items: readonly Item[]): Turn[] {
  const pairs: Array<[Turn, Turn]> = []
  let asked: string | null = null
  for (const item of items) {
    if (item.kind === 'user') {
      const said = item.picture ? `${item.text.slice(0, MAX_TURN_CHARS - PICTURE_NOTE.length)}${PICTURE_NOTE}` : item.text
      // A message added before any reply is part of the same question.
      asked = item.steer && asked !== null ? `${asked}\n${said}` : said
    }
    else if (item.kind === 'assistant') {
      // The server refuses a blank turn, so a reply that is only whitespace is left out with its question.
      if (asked !== null) {
        if (asked.trim() && item.text.trim()) pairs.push([{ role: 'user', text: asked.slice(0, MAX_TURN_CHARS) }, { role: 'assistant', text: item.text.slice(0, MAX_TURN_CHARS) }])
        asked = null
      } else if (pairs.length > 0 && item.text.trim()) {
        const reply = pairs[pairs.length - 1][1]
        reply.text = `${reply.text}\n${item.text}`.slice(0, MAX_TURN_CHARS)
      }
    }
  }
  const size = (): number => pairs.reduce((sum, [question, answer]) => sum + question.text.length + answer.text.length, 0)
  while (pairs.length * 2 > MAX_HISTORY_TURNS || size() > MAX_HISTORY_CHARS) pairs.shift()
  return pairs.flat()
}

const AFTER_WAIT_MS = 30_000
const pause = (ms: number): Promise<unknown> => new Promise((resolve) => window.setTimeout(resolve, ms))

const BUSY_NOTE = 'A run is in progress; ask again when it finishes.'

// Your own key answers when chosen, and also when the server says it has no model; a failed status request says nothing.
const usesOwn = (own: OwnModel | null, source: Source, status: AiStatus | null): boolean =>
  own !== null && (source === 'mine' || (status?.enabled === false && !status.unreachable))

// A run outlives a switch of canvas, which remounts the drawer, so the runs under way are kept outside it.
interface LiveRun { base: string; started: Promise<StartedRun> }
const liveRuns = new Map<string, LiveRun>()

// A stop asked for before the server has answered with the run id is carried out as soon as it does.
const endRun = (run: LiveRun): void => { void run.started.then(({ runId }) => stopRun(run.base, runId), () => undefined) }

// A closed or reloaded tab must not leave a run spending tokens.
window.addEventListener('pagehide', () => liveRuns.forEach(endRun))

export function AiDrawer({ canvasId, open, activeFrame, request, scene, onClose }: Props): JSX.Element {
  const base = canvasBaseOf(canvasId)
  const [status, setStatus] = useState<AiStatus | null>(null)
  const [items, setItems] = useState<Item[]>(() => loadChat(canvasId))
  const [own, setOwn] = useState<OwnModel | null>(loadOwn)
  const [source, setSource] = useState<Source>(loadSource)
  const [connecting, setConnecting] = useState(false)
  const [handed, setHanded] = useState(() => handedMessage(canvasId))
  const [input, setInput] = useState(handed ?? '')
  const [running, setRunning] = useState(() => liveRuns.has(canvasId))
  const [onlyFrame, setOnlyFrame] = useState(true)
  const [picture, setPicture] = useState<Picture | null>(null)
  // Added to the run and not yet given to the model.
  const [waiting, setWaiting] = useState<string[]>([])
  const [preparing, setPreparing] = useState(false)
  // Counts attachments and removals, so a slow read never replaces a later choice.
  const chosen = useRef(0)
  const picker = useRef<HTMLInputElement>(null)
  const reading = useRef(new AbortController())
  const nextId = useRef(items.reduce((max, item) => Math.max(max, item.id), 0) + 1)
  const log = useRef<HTMLDivElement>(null)
  const [rated, setRated] = useState<RatedRun | null>(null)
  // Counts runs and new chats, so a picture taken late is never offered for a later one.
  const turn = useRef(0)

  const add = (kind: Item['kind'], text: string): void => setItems((all) => [...all, { id: nextId.current++, kind, text }])

  const refreshStatus = (): void => { fetchAiStatus(base).then(setStatus).catch(() => setStatus({ enabled: false, unreachable: true, reason: 'The server could not be reached.', busy: false })) }

  // Closing only hides the drawer, so a run and the chat survive it; it just stops asking the server how it is.
  useEffect(() => {
    if (!open) return
    refreshStatus()
    const poll = window.setInterval(refreshStatus, 4000)
    return () => window.clearInterval(poll)
  }, [open])

  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }) }, [items, waiting, rated])
  // Saved when a run starts and when it ends, not per streamed token; the server replays a run's events to whoever returns.
  useEffect(() => { if (!running) saveChat(canvasId, items) }, [items, running])

  // Only one: the same words may be waiting twice.
  const dropWaiting = (text: string): void => setWaiting((all) => { const at = all.indexOf(text); return at < 0 ? all : all.filter((_, i) => i !== at) })

  const onEvent = (event: AiEvent): void => {
    if (event.type === 'text') {
      setItems((all) => {
        const last = all[all.length - 1]
        return last?.kind === 'assistant'
          ? [...all.slice(0, -1), { ...last, text: last.text + event.text }]
          : [...all, { id: nextId.current++, kind: 'assistant', text: event.text }]
      })
    } else if (event.type === 'tool') {
      const ran = event.canvas ? `${event.name} on “${event.canvas}”` : event.name
      add('tool', event.isError ? `failed ${ran}${event.detail ? `: ${event.detail}` : ''}` : `ran ${ran}`)
    }
    else if (event.type === 'steer') {
      dropWaiting(event.text)
      if (event.read) setItems((all) => [...all, { id: nextId.current++, kind: 'user', text: event.text, steer: true }])
      else {
        add('note', `Not read before the run ended: ${event.text}`)
        setInput((current) => current || event.text)
      }
    }
    else if (event.type === 'error') add('error', event.message)
    else if (event.stopped) add('note', 'Stopped.')
  }

  // `asked` is what this drawer sent; a run it only came back to has no earlier picture, so it is not offered for rating.
  const follow = async (run: LiveRun, asked?: { request: string; model: string; frame?: string; before: SceneCopy | null }): Promise<void> => {
    const { signal } = reading.current
    const mine = turn.current
    let started: StartedRun | null = null
    let reply = ''
    // Messages the run read on its way shaped what is rated; one it never read did not.
    const added: string[] = []
    setRunning(true)
    try {
      started = await run.started
      const { runId } = started
      let finished = false
      await streamRun(base, runId, (event) => { if (event.type === 'done' || event.type === 'error') finished = true; if (event.type === 'text') reply += event.text; if (event.type === 'steer' && event.read) added.push(event.text); onEvent(event) }, signal)
      if (!finished) add('error', 'The connection to the run was lost.')
    } catch (error) {
      if (!signal.aborted) add('error', (error as Error).message)
    }
    // Left mid-run: the run stays listed, and the drawer that comes back reads it.
    if (signal.aborted) return
    liveRuns.delete(canvasId)
    setWaiting([])
    setRunning(false)
    refreshStatus()
    const url = started?.ratingUrl
    if (!asked || !url) return
    // The last changes arrive over the WebSocket, which may trail the end of the run.
    await pause(1000)
    let after = scene(asked.frame)
    // Updates wait while the user draws or types. If that outlasts this, the run is rated without pictures.
    for (let waited = 0; asked.before && !after && waited < AFTER_WAIT_MS && !signal.aborted; waited += 250) {
      await pause(250)
      after = scene(asked.frame)
    }
    if (signal.aborted || mine !== turn.current) return
    setRated({ id: started!.runId, url, request: [asked.request, ...added].join('\n'), reply, model: asked.model, before: asked.before, after })
  }

  useEffect(() => {
    reading.current = new AbortController()
    const run = liveRuns.get(canvasId)
    if (run) void follow(run)
    return () => reading.current.abort()
  }, [])

  // A handed message stops being one as soon as the user edits or sends what is in the box.
  const forgetHanded = (): void => {
    if (handed === null) return
    setHanded(null)
    dropHandedMessage()
  }

  const steer = async (): Promise<void> => {
    const message = input.trim()
    const run = liveRuns.get(canvasId)
    if (!message || !run) return
    setInput('')
    forgetHanded()
    setWaiting((all) => [...all, message])
    try {
      await steerRun(run.base, await run.started, message)
    } catch (error) {
      dropWaiting(message)
      setInput((current) => current || message)
      add('error', (error as Error).message)
    }
  }

  const send = async (override?: string): Promise<void> => {
    const message = (override ?? input).trim()
    const attached = override === undefined ? picture : null
    if ((!message && !attached) || running || (override === undefined && preparing)) return
    const said = message || PICTURE_MESSAGE
    const history = toTurns(items)
    if (override === undefined) { setInput(''); setPicture(null); forgetHanded() }
    const asked: Item = { id: nextId.current++, kind: 'user', text: said, ...(attached ? { picture: true } : {}) }
    setItems((all) => [...all, asked])
    saveChat(canvasId, [...items, asked])
    const frame = override === undefined && onlyFrame && activeFrame ? activeFrame.id : undefined
    const sent = { request: said, model: (useOwn ? own?.model : status?.model) ?? '', frame, before: scene(frame) }
    turn.current += 1
    setRated(null)
    const run: LiveRun = { base, started: startRun(base, useOwn ? own : null, said, frame, history, attached ?? undefined) }
    // A run that never started has not used the picture.
    if (attached) run.started.catch(() => setPicture((later) => later ?? attached))
    liveRuns.set(canvasId, run)
    await follow(run, sent)
  }

  // A request is decided on a status asked for now (polling stops while the drawer is closed), and run from the next
  // render so it sees the state that status produced. With no model or a run under way it is dropped, not kept for later.
  // The effect depends on the request id alone. A comment may be anywhere on the canvas, so its run is not frame-scoped.
  const handled = useRef(0)
  const [queued, setQueued] = useState<string | null>(null)
  useEffect(() => {
    if (!request || request.id === handled.current) return
    handled.current = request.id
    if (running) { add('note', BUSY_NOTE); return }
    fetchAiStatus(base).then((fresh) => {
      setStatus(fresh)
      if (!usesOwn(own, source, fresh) && fresh.enabled !== true) add('note', 'Connect a model first, then ask again.')
      else if (fresh.busy) add('note', BUSY_NOTE)
      else setQueued(request.text)
    }).catch(() => add('error', 'The server could not be reached.'))
  }, [request])
  useEffect(() => {
    if (queued === null) return
    setQueued(null)
    if (running) add('note', BUSY_NOTE)
    else void send(queued)
  }, [queued])

  const attach = (file: File): void => {
    const turn = ++chosen.current
    setPreparing(true)
    readPicture(file)
      .then((read) => { if (turn === chosen.current) setPicture(read) })
      .catch((error: Error) => { if (turn === chosen.current) add('error', error.message) })
      .finally(() => { if (turn === chosen.current) setPreparing(false) })
  }
  const unattach = (): void => { chosen.current += 1; setPicture(null); setPreparing(false) }

  // Pasted or dropped anywhere on the drawer. A dropped file must be caught even when refused, or the browser opens it.
  const take = (event: { preventDefault: () => void }, files: FileList): void => {
    const file = files[0]
    if (!file) return
    event.preventDefault()
    if (ready) attach(file)
  }

  const stop = (): void => {
    const run = liveRuns.get(canvasId)
    if (run) endRun(run)
  }

  // Your own key also answers when the server says it has no model, so a saved key is never idle. A failed status request
  // says nothing, and must not start spending your key.
  const useOwn = usesOwn(own, source, status)
  const ready = useOwn || status?.enabled === true
  const busyElsewhere = status?.busy === true && !running
  // A message handed to this canvas goes, on the whole canvas, as soon as something can answer it.
  useEffect(() => {
    if (handed === null || status === null || !ready || status.busy || running || queued !== null) return
    forgetHanded()
    setInput('')
    void send(handed)
  }, [handed, status, ready, running, queued])
  const changeOwn = (next: OwnModel | null): void => { saveOwn(next); setOwn(next) }
  const changeSource = (next: Source): void => { saveSource(next); setSource(next) }
  // With nothing to answer the chat, the way to connect something is the whole panel.
  const showConnect = connecting || (status !== null && !ready)

  return (
    <aside className="ai-drawer" aria-label="AI chat" hidden={!open}
      // Text that carries a picture of itself, such as spreadsheet cells, is pasted as text.
      onPaste={(event) => { if (!event.clipboardData.getData('text/plain')) take(event, event.clipboardData.files) }}
      onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}
      onDrop={(event) => take(event, event.dataTransfer.files)}>
      <div className="ai-head">
        <strong>AI chat</strong>
        <span className="ai-model">{useOwn && own ? `${own.model} (your key)` : status?.enabled ? status.model : ''}</span>
        <button className="btn-secondary" onClick={() => setConnecting((on) => !on)} aria-pressed={connecting} disabled={status !== null && !ready} title="Change who answers, or connect your own agent">Connect</button>
        <button className="btn-secondary" onClick={() => { setItems([]); unattach(); turn.current += 1; setRated(null) }} disabled={running || items.length === 0}>New chat</button>
        <button className="btn-secondary" onClick={onClose} aria-label="Close AI chat">×</button>
      </div>

      {showConnect && (
        <AiConnect status={status} source={useOwn ? 'mine' : 'server'} own={own} mcpUrl={`${window.location.origin}${base}/mcp`} onSource={changeSource} onOwn={changeOwn} onDone={() => setConnecting(false)} />
      )}

      <div className="ai-log" ref={log} role="log" aria-live="polite">
        {items.length === 0 && ready && <p className="ai-empty">Ask for a change to the canvas. It reads the canvas each time, so earlier shapes need no explaining.</p>}
        {items.map((item) => <div key={item.id} className={`ai-item ai-${item.kind}`}>{item.kind === 'assistant' ? <Markdown text={item.text} /> : item.text}{item.picture && <small className="ai-pictured">with a picture</small>}</div>)}
        {waiting.map((text, i) => <div key={i} className="ai-item ai-user ai-waiting">{text}<small>read at the next step</small></div>)}
        {rated && !running && <RunRating key={rated.id} run={rated} />}
      </div>

      {busyElsewhere && <p className="ai-note">Another run is in progress; wait for it to finish.</p>}

      <div className="ai-composer">
        {activeFrame && (
          <label className="ai-scope">
            <input type="checkbox" checked={onlyFrame} onChange={(event) => setOnlyFrame(event.target.checked)} /> Only change “{activeFrame.name}”
          </label>
        )}
        {picture && (
          <div className="ai-picture">
            <img src={`data:${picture.mediaType};base64,${picture.data}`} alt="Attached picture" />
            <button className="btn-secondary" onClick={unattach} aria-label="Remove picture">×</button>
          </div>
        )}
        <textarea
          aria-label="Message"
          value={input}
          maxLength={MAX_TURN_CHARS}
          placeholder={running ? 'Add to what it is doing' : picture ? PICTURE_MESSAGE : 'Draw, change or tidy something'}
          disabled={!ready}
          onChange={(event) => { setInput(event.target.value); forgetHanded() }}
          onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void (running ? steer() : send()) } }}
        />
        <div className="ai-send">
          <button className="btn-secondary" onClick={() => picker.current?.click()} disabled={!ready} title="Attach a picture of a diagram (or paste or drop one here)">{preparing ? 'Reading…' : 'Picture'}</button>
          <input ref={picker} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) attach(file) }} />
          {running && <button className="btn-secondary" onClick={stop}>Stop</button>}
          {running
            ? <button className="btn-primary" onClick={() => void steer()} disabled={!input.trim()}>Send</button>
            : <button className="btn-primary" onClick={() => void send()} disabled={!ready || busyElsewhere || preparing || (!input.trim() && !picture)}>Send</button>}
        </div>
      </div>
    </aside>
  )
}
