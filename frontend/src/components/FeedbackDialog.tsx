import { useEffect, useState } from 'react'

interface Report {
  title: string
  body: string
  issueUrl?: string
  truncated: boolean
  sendUrl?: string
}

// Two steps, so that nothing leaves the machine unread: write it, then read the exact report before opening the link that carries it.
export function FeedbackDialog({ base, onClose }: { base: string; onClose: () => void }): JSX.Element {
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [diagnostics, setDiagnostics] = useState(true)
  const [report, setReport] = useState<Report | null>(null)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null)

  // A stray Escape or click outside must not throw away what was typed; the × always closes.
  const dismiss = (): void => { if (sent || (!text.trim() && !title.trim())) onClose() }
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') dismiss() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const prepare = async (): Promise<void> => {
    setBusy(true)
    setMessage(null)
    try {
      const response = await fetch(`${base}/api/feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, title, diagnostics }) })
      const data = await response.json().catch(() => null) as (Report & { success?: boolean; error?: string }) | null
      if (!response.ok || !data?.success) throw new Error(data?.error ?? 'Could not prepare the report')
      setReport(data)
    } catch (error) {
      setMessage({ text: (error as Error).message, failed: true })
    } finally {
      setBusy(false)
    }
  }

  // From the page, not the canvas server: whoever receives it then sees what the browser sends them anyway, such as a cookie on the same site.
  const send = async (): Promise<void> => {
    setBusy(true)
    setMessage(null)
    try {
      // A redirect is a failure: a sign-in page answering 200 must not pass for received.
      const response = await fetch(report!.sendUrl!, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: report!.title, body: report!.body }) })
      if (!response.ok) {
        const data = await response.json().catch(() => null) as { error?: string } | null
        throw new Error(data?.error ?? `HTTP ${response.status}`)
      }
      setSent(true)
      setMessage({ text: 'Sent.', failed: false })
    } catch (error) {
      setMessage({ text: `Could not send: ${(error as Error).message}`, failed: true })
    } finally {
      setBusy(false)
    }
  }

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(report!.body)
      setMessage({ text: 'Copied to the clipboard.', failed: false })
    } catch {
      setMessage({ text: 'Could not copy: select the text above instead.', failed: true })
    }
  }

  return (
    <div className="dialog-backdrop" onClick={dismiss}>
      <div className="dialog" role="dialog" aria-label="Feedback" onClick={(event) => event.stopPropagation()}>
        <div className="dialog-head">
          <strong>Feedback</strong>
          <button className="btn-secondary" onClick={onClose} aria-label="Close">×</button>
        </div>
        {report ? (
          <div className="dialog-body">
            <p className="dialog-hint">
              {!sent && 'Nothing has been sent. '}
              {report.sendUrl && 'Send gives this text to whoever runs this server. '}
              {report.issueUrl ? 'Opening the GitHub issue passes this text to GitHub; it is public once you submit it there.' : !report.sendUrl && 'Copy this into an issue at the project’s repository.'}
            </p>
            <strong>{report.title}</strong>
            <pre className="dialog-report" tabIndex={0} aria-label="Report">{report.body}</pre>
            {report.truncated && <p className="dialog-hint">Too long for a link: it carries only the start. Copy the report and paste it into the issue.</p>}
            <div className="dialog-actions">
              {report.sendUrl && <button className="btn-primary" disabled={busy || sent} onClick={() => void send()}>Send</button>}
              {report.issueUrl && <a className={report.sendUrl ? 'btn-secondary' : 'btn-primary'} href={report.issueUrl} target="_blank" rel="noopener noreferrer">Open GitHub issue</a>}
              <button className="btn-secondary" onClick={() => void copy()}>Copy report</button>
              <button className="btn-secondary" disabled={busy} onClick={() => { setReport(null); setMessage(null); setSent(false) }}>Edit</button>
              {message && <span className={message.failed ? 'dialog-error' : 'dialog-note'} role="status">{message.text}</span>}
            </div>
          </div>
        ) : (
          <div className="dialog-body">
            <label className="dialog-field">
              Title (optional)
              <input value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <label className="dialog-field">
              What worked, what did not, what would help
              <textarea rows={8} maxLength={60000} autoFocus value={text} onChange={(event) => setText(event.target.value)} />
            </label>
            <label><input type="checkbox" checked={diagnostics} onChange={(event) => setDiagnostics(event.target.checked)} /> Add versions, platform and browser (nothing from your diagram)</label>
            <div className="dialog-actions">
              <button className="btn-primary" disabled={busy || !text.trim()} onClick={() => void prepare()}>Review</button>
              {message && <span className="dialog-error" role="status">{message.text}</span>}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
