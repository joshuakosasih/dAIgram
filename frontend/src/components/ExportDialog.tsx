import { useEffect, useState } from 'react'
import { zipSync } from 'fflate'
import { download } from '../utils/fileActions'
import { WATERMARK_MAX_LENGTH } from '../../../src/core/watermark'
import type { NavLink } from '../utils/navLinks'

export interface ExportFrame { id: string; name: string }

interface Props {
  canvasId: string
  canvasName: string
  base: string
  frames: ExportFrame[]
  selectedIds: string[]
  activeFrame: string | null
  dark: boolean
  panels: NavLink[]
  // Changes whenever the server's scene does.
  revision: number
  // The server draws the pictures, so it has to hold what the page shows.
  save: () => Promise<void>
  onClose: () => void
}

type Scope = 'canvas' | 'frame' | 'selection'

interface Shot { name: string; body: Record<string, unknown> }

// Each frame shown is one render on the server.
const PREVIEW_LIMIT = 12

const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

async function render(base: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<Blob> {
  const response = await fetch(`${base}/api/export/image`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal })
  const data = await response.json().catch(() => null) as { success?: boolean; data?: string; format?: string; error?: string } | null
  if (!response.ok || !data?.success || !data.data) throw new Error(data?.error ?? 'Could not render the picture')
  // SVG comes as text, PNG as base64.
  if (data.format === 'svg') return new Blob([data.data], { type: 'image/svg+xml' })
  return new Blob([Uint8Array.from(atob(data.data), (c) => c.charCodeAt(0))], { type: 'image/png' })
}

// `first` until the value has held still.
function useSettled<T>(value: T, first: T): T {
  const [settled, setSettled] = useState<T>(first)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), 300)
    return () => clearTimeout(timer)
  }, [value])
  return settled
}

// Give it a key made from the shots: it draws them once.
function Preview({ base, shots }: { base: string; shots: Shot[] }): JSX.Element {
  const [urls, setUrls] = useState<string[]>([])
  const [failure, setFailure] = useState('')
  const shown = shots.slice(0, PREVIEW_LIMIT)

  useEffect(() => {
    const controller = new AbortController()
    const made: string[] = []
    void (async () => {
      // One at a time, so a canvas with many frames does not queue them all on the server.
      for (const shot of shown) {
        const picture = await render(base, shot.body, controller.signal)
        if (controller.signal.aborted) return
        made.push(URL.createObjectURL(picture))
        setUrls([...made])
      }
    })().catch((error: Error) => { if (!controller.signal.aborted) setFailure(error.message) })
    return () => {
      controller.abort()
      made.forEach((url) => URL.revokeObjectURL(url))
    }
  }, [])

  return (
    <div className="dialog-preview" aria-label="Preview" role="group" aria-busy={!failure && urls.length < shown.length}>
      {urls.map((url, i) => (
        <figure key={url}>
          <img src={url} alt={`Preview of ${shown[i]!.name}`} />
          {shots.length > 1 && <figcaption>{shown[i]!.name}</figcaption>}
        </figure>
      ))}
      {failure ? <span className="dialog-error">No preview: {failure}</span> : urls.length < shown.length ? <span>Drawing the preview…</span> : null}
      {!failure && urls.length === shown.length && shots.length > shown.length && <span>and {shots.length - shown.length} more</span>}
    </div>
  )
}

// The picture is drawn by the server, so one that carries its scene also names the canvas (and frame) it came from.
export function ExportDialog({ canvasId, canvasName, base, frames, selectedIds, activeFrame, dark, panels, revision, save, onClose }: Props): JSX.Element {
  const [tab, setTab] = useState<string>('export')
  const [scope, setScope] = useState<Scope>(selectedIds.length ? 'selection' : activeFrame ? 'frame' : 'canvas')
  const [frameId, setFrameId] = useState<string>(activeFrame ?? frames[0]?.id ?? '')
  const [format, setFormat] = useState<'png' | 'svg'>('png')
  const [embedScene, setEmbedScene] = useState(true)
  const [background, setBackground] = useState(true)
  const [eachFrame, setEachFrame] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null)
  const [saved, setSaved] = useState(false)
  // Our own save is echoed back as a change: waiting for it to settle draws once, not twice.
  const drawn = useSettled<number | null>(saved ? revision : null, null)
  // null until typed in: the server then draws what it is configured with.
  const [watermark, setWatermark] = useState<string | null>(null)
  const [configured, setConfigured] = useState<{ watermark: string; fixed: boolean } | null>(null)
  // Typing in it must not draw a preview for every letter.
  const settledWatermark = useSettled(watermark, null)

  useEffect(() => {
    void fetch(`${base}/api/export/options`).then(async (response) => {
      if (response.ok) setConfigured(await response.json() as { watermark: string; fixed: boolean })
    }).catch(() => {})
  }, [base])

  useEffect(() => { void save().finally(() => setSaved(true)) }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const frame = frames.find((f) => f.id === frameId)
  const embedded = format === 'png' && embedScene
  const zipped = scope === 'canvas' && eachFrame && frames.length > 0
  const request = (): Record<string, unknown> => ({
    format, background, dark, scale: 2,
    embedScene: embedded,
    ...(watermark === null ? {} : { watermark }),
    ...(scope === 'frame' ? { frameId } : scope === 'selection' ? { elementIds: selectedIds } : {})
  })
  const stem = slug(canvasName) || canvasId
  const filename = zipped ? `${stem}-frames.zip` : `${stem}${scope === 'frame' && frame ? `-${slug(frame.name)}` : ''}${embedded ? '.excalidraw' : ''}.${format}`

  // Drawn as the file will be, but at 1x and without the scene. Never by the browser tab, which would reload the canvas in every open page.
  const preview = (body: Record<string, unknown>): Record<string, unknown> => ({ ...body, scale: 1, embedScene: false, renderer: 'node', watermark: settledWatermark ?? undefined })
  const shots: Shot[] = zipped
    ? frames.map((f) => ({ name: f.name, body: preview({ ...request(), frameId: f.id }) }))
    : [{ name: scope === 'frame' && frame ? frame.name : scope === 'selection' ? 'the selection' : 'the whole canvas', body: preview(request()) }]

  // One picture for each frame, numbered in the order the frames are listed in.
  const zipFrames = async (): Promise<Blob> => {
    const files: Record<string, Uint8Array> = {}
    for (const [i, f] of frames.entries()) {
      const picture = await render(base, { ...request(), frameId: f.id })
      files[`${String(i + 1).padStart(2, '0')}-${slug(f.name) || 'frame'}${embedded ? '.excalidraw' : ''}.${format}`] = new Uint8Array(await picture.arrayBuffer())
    }
    // Stored, not deflated: PNG is compressed already.
    return new Blob([zipSync(files, { level: 0 })], { type: 'application/zip' })
  }

  const run = async (action: 'download' | 'copy'): Promise<void> => {
    setBusy(true)
    setMessage(null)
    try {
      await save()
      const blob = zipped ? await zipFrames() : await render(base, request())
      if (action === 'copy') {
        await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })])
        setMessage({ text: 'Copied to the clipboard.', failed: false })
      } else {
        download(blob, filename)
        setMessage({ text: `Saved ${filename}.`, failed: false })
      }
    } catch (error) {
      setMessage({ text: (error as Error).message, failed: true })
    } finally {
      setBusy(false)
    }
  }

  const panel = panels.find((p) => p.href === tab)
  const panelUrl = panel ? `${panel.href}${panel.href.includes('?') ? '&' : '?'}canvas=${encodeURIComponent(canvasId)}${scope === 'frame' && frame ? `&frame=${encodeURIComponent(frame.name)}` : ''}&embed=1` : ''

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog" role="dialog" aria-label="Export and share" onClick={(event) => event.stopPropagation()}>
        <div className="dialog-head">
          <div className="dialog-tabs" role="tablist">
            <button role="tab" aria-selected={tab === 'export'} className={tab === 'export' ? 'btn-primary' : 'btn-secondary'} onClick={() => setTab('export')}>Export image</button>
            {panels.map((p) => (
              <button key={p.href} role="tab" aria-selected={tab === p.href} className={tab === p.href ? 'btn-primary' : 'btn-secondary'} onClick={() => setTab(p.href)}>{p.label}</button>
            ))}
          </div>
          <button className="btn-secondary" onClick={onClose} aria-label="Close">×</button>
        </div>

        {tab === 'export' && (
          <div className="dialog-body">
            {drawn === null
              ? <div className="dialog-preview"><span>Drawing the preview…</span></div>
              : <Preview key={`${drawn} ${JSON.stringify(shots)}`} base={base} shots={shots} />}
            <fieldset>
              <legend>What</legend>
              <label><input type="radio" name="scope" checked={scope === 'canvas'} onChange={() => setScope('canvas')} /> The whole canvas</label>
              {scope === 'canvas' && frames.length > 0 && (
                <label className="dialog-sub"><input type="checkbox" checked={eachFrame} onChange={(event) => setEachFrame(event.target.checked)} /> Every frame on its own, as a zip ({frames.length})</label>
              )}
              <label>
                <input type="radio" name="scope" checked={scope === 'frame'} disabled={frames.length === 0} onChange={() => setScope('frame')} /> A frame
                <select value={frameId} disabled={scope !== 'frame'} onChange={(event) => setFrameId(event.target.value)} aria-label="Frame">
                  {frames.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </label>
              <label><input type="radio" name="scope" checked={scope === 'selection'} disabled={selectedIds.length === 0} onChange={() => setScope('selection')} /> What is selected ({selectedIds.length})</label>
            </fieldset>
            <fieldset>
              <legend>Picture</legend>
              <label><input type="radio" name="format" checked={format === 'png'} onChange={() => setFormat('png')} /> PNG</label>
              <label><input type="radio" name="format" checked={format === 'svg'} onChange={() => setFormat('svg')} /> SVG</label>
              <label><input type="checkbox" checked={embedScene} disabled={format !== 'png'} onChange={(event) => setEmbedScene(event.target.checked)} /> Embed scene (the picture can be opened and edited again)</label>
              <label><input type="checkbox" checked={background} onChange={(event) => setBackground(event.target.checked)} /> Background</label>
              {configured && !configured.fixed && (
                <label className="dialog-field">Watermark
                  <input type="text" value={watermark ?? configured.watermark} maxLength={WATERMARK_MAX_LENGTH} placeholder="None" onChange={(event) => setWatermark(event.target.value)} />
                </label>
              )}
            </fieldset>
            <div className="dialog-actions">
              <button className="btn-primary" disabled={busy} onClick={() => void run('download')}>Download</button>
              <button className="btn-secondary" disabled={busy || format !== 'png' || zipped} onClick={() => void run('copy')}>Copy</button>
              {message && <span className={message.failed ? 'dialog-error' : 'dialog-note'} role="status">{message.text}</span>}
            </div>
          </div>
        )}

        {panel && <iframe className="dialog-panel" title={panel.label} src={panelUrl} sandbox="allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox" />}
      </div>
    </div>
  )
}
