import { useEffect, useState } from 'react'
import { zipSync } from 'fflate'
import { download } from '../utils/fileActions'
import type { NavLink } from '../utils/navLinks'

export interface ExportFrame { id: string; name: string }

interface Props {
  canvasId: string
  base: string
  frames: ExportFrame[]
  selectedIds: string[]
  activeFrame: string | null
  dark: boolean
  panels: NavLink[]
  onClose: () => void
}

type Scope = 'canvas' | 'frame' | 'selection' | 'frames'

const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

async function render(base: string, body: Record<string, unknown>): Promise<Blob> {
  const response = await fetch(`${base}/api/export/image`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const data = await response.json().catch(() => null) as { success?: boolean; data?: string; format?: string; error?: string } | null
  if (!response.ok || !data?.success || !data.data) throw new Error(data?.error ?? 'Could not render the picture')
  const bytes = Uint8Array.from(atob(data.data), (c) => c.charCodeAt(0))
  return new Blob([bytes], { type: data.format === 'svg' ? 'image/svg+xml' : 'image/png' })
}

// The picture is drawn by the server, so one that carries its scene also names the canvas (and frame) it came from.
export function ExportDialog({ canvasId, base, frames, selectedIds, activeFrame, dark, panels, onClose }: Props): JSX.Element {
  const [tab, setTab] = useState<string>('export')
  const [scope, setScope] = useState<Scope>(selectedIds.length ? 'selection' : activeFrame ? 'frame' : 'canvas')
  const [frameId, setFrameId] = useState<string>(activeFrame ?? frames[0]?.id ?? '')
  const [format, setFormat] = useState<'png' | 'svg'>('png')
  const [embedScene, setEmbedScene] = useState(true)
  const [background, setBackground] = useState(true)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null)

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const frame = frames.find((f) => f.id === frameId)
  const embedded = format === 'png' && embedScene
  const request = (): Record<string, unknown> => ({
    format, background, dark, scale: 2,
    ...(embedded ? { embedScene: true } : {}),
    ...(scope === 'frame' ? { frameId } : scope === 'selection' ? { elementIds: selectedIds } : {})
  })
  const filename = scope === 'frames' ? `${canvasId}-frames.zip` : `${canvasId}${scope === 'frame' && frame ? `-${slug(frame.name)}` : ''}${embedded ? '.excalidraw' : ''}.${format}`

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
      const blob = scope === 'frames' ? await zipFrames() : await render(base, request())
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
            <fieldset>
              <legend>What</legend>
              <label><input type="radio" name="scope" checked={scope === 'canvas'} onChange={() => setScope('canvas')} /> The whole canvas</label>
              <label>
                <input type="radio" name="scope" checked={scope === 'frame'} disabled={frames.length === 0} onChange={() => setScope('frame')} /> A frame
                <select value={frameId} disabled={scope !== 'frame'} onChange={(event) => setFrameId(event.target.value)} aria-label="Frame">
                  {frames.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </label>
              <label><input type="radio" name="scope" checked={scope === 'frames'} disabled={frames.length === 0} onChange={() => setScope('frames')} /> Every frame, as a zip ({frames.length})</label>
              <label><input type="radio" name="scope" checked={scope === 'selection'} disabled={selectedIds.length === 0} onChange={() => setScope('selection')} /> What is selected ({selectedIds.length})</label>
            </fieldset>
            <fieldset>
              <legend>Picture</legend>
              <label><input type="radio" name="format" checked={format === 'png'} onChange={() => setFormat('png')} /> PNG</label>
              <label><input type="radio" name="format" checked={format === 'svg'} onChange={() => setFormat('svg')} /> SVG</label>
              <label><input type="checkbox" checked={embedScene} disabled={format !== 'png'} onChange={(event) => setEmbedScene(event.target.checked)} /> Embed scene (the picture can be opened and edited again)</label>
              <label><input type="checkbox" checked={background} onChange={(event) => setBackground(event.target.checked)} /> Background</label>
            </fieldset>
            <div className="dialog-actions">
              <button className="btn-primary" disabled={busy} onClick={() => void run('download')}>Download</button>
              <button className="btn-secondary" disabled={busy || format !== 'png' || scope === 'frames'} onClick={() => void run('copy')}>Copy</button>
              {message && <span className={message.failed ? 'dialog-error' : 'dialog-note'} role="status">{message.text}</span>}
            </div>
          </div>
        )}

        {panel && <iframe className="dialog-panel" title={panel.label} src={panelUrl} sandbox="allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox" />}
      </div>
    </div>
  )
}
