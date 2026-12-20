import { useState } from 'react'
import { PRESETS } from '../utils/aiSettings'
import type { OwnModel, Source } from '../utils/aiSettings'
import type { AiStatus } from '../utils/aiClient'

interface Props {
  status: AiStatus | null
  source: Source
  own: OwnModel | null
  mcpUrl: string
  onSource: (source: Source) => void
  onOwn: (own: OwnModel | null) => void
  /** A model was chosen: the caller can close the panel; the Connect button brings it back. */
  onDone: () => void
}

const presetOf = (own: OwnModel | null): string =>
  own ? (PRESETS.find((p) => p.provider === own.provider && p.baseUrl === own.baseUrl && p.id !== 'custom')?.id ?? 'custom') : PRESETS[0]!.id

// How the chat is answered, and how another agent can draw on this canvas. The chat uses one model at a time; an agent
// connected over MCP works alongside it.
export function AiConnect({ status, source, own, mcpUrl, onSource, onOwn, onDone }: Props): JSX.Element {
  const [editing, setEditing] = useState(false)
  // "My own key" chosen before there is a key to use: the radio is selected so its form can be filled in.
  const [wantMine, setWantMine] = useState(false)
  const [preset, setPreset] = useState(presetOf(own))
  const [baseUrl, setBaseUrl] = useState(own?.baseUrl ?? PRESETS[0]!.baseUrl)
  const [model, setModel] = useState(own?.model ?? '')
  const [apiKey, setApiKey] = useState(own?.apiKey ?? '')
  const chosen = PRESETS.find((p) => p.id === preset)!
  const site = new URL(mcpUrl)
  const canvasId = /\/c\/([^/]+)\/mcp$/.exec(site.pathname)?.[1] ?? 'main'

  const pick = (id: string): void => {
    setPreset(id)
    setBaseUrl(PRESETS.find((p) => p.id === id)!.baseUrl)
  }

  const save = (): void => {
    const next: OwnModel = { provider: chosen.provider, baseUrl: chosen.provider === 'anthropic' ? '' : baseUrl.trim(), model: model.trim(), apiKey: apiKey.trim() }
    onOwn(next)
    onSource('mine')
    setEditing(false)
    setWantMine(false)
    onDone()
  }

  const serverReady = status?.enabled === true
  // With no server model and no key yet, the own key is the only choice, so its form is the way forward. With a saved key,
  // `source` says whether it is in use.
  const mineSelected = (source === 'mine' && own !== null) || wantMine || (status !== null && !serverReady && own === null)
  const showForm = mineSelected && (own === null || editing)
  // They travel as header values, which accept only visible ASCII; anything else would fail every message.
  const visible = (text: string): boolean => /^[\x21-\x7e]+$/.test(text)
  const complete = visible(model.trim()) && visible(apiKey.trim()) && (chosen.provider === 'anthropic' || visible(baseUrl.trim()))

  return (
    <section className="ai-connect" aria-label="Connect an AI">
      <h3>Who answers this chat</h3>
      <label className={`ai-source${serverReady ? '' : ' ai-source-off'}`}>
        <input type="radio" name="ai-source" checked={!mineSelected && serverReady} disabled={!serverReady} onChange={() => { setWantMine(false); setEditing(false); onSource('server'); onDone() }} />
        <span>
          The server&apos;s model{serverReady ? ` (${status?.model})` : ''}
          {!serverReady && <small>{status?.reason ?? 'Not available.'}</small>}
        </span>
      </label>
      <label className="ai-source">
        <input type="radio" name="ai-source" checked={mineSelected} onChange={() => { setWantMine(true); if (own) { onSource('mine'); onDone() } }} />
        <span>
          My own key{own ? ` (${own.model})` : ''}
          <small>{own ? 'Saved in this browser only; sent with each message, never stored by the server.' : 'Your provider, model and key; kept in this browser only.'}</small>
        </span>
      </label>

      {mineSelected && own && !editing && (
        <div className="ai-connect-row">
          <button className="btn-secondary" onClick={() => setEditing(true)}>Change key</button>
          <button className="btn-secondary" onClick={() => { onOwn(null); pick(PRESETS[0]!.id); setApiKey(''); setModel(''); setWantMine(false); if (source === 'mine') onSource('server') }}>Remove key</button>
        </div>
      )}

      {showForm && (
        <form className="ai-connect-form" onSubmit={(event) => { event.preventDefault(); if (complete) save() }}>
          <label>Provider
            <select value={preset} onChange={(event) => pick(event.target.value)}>
              {PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </label>
          {chosen.provider !== 'anthropic' && (
            <label>Base URL
              <input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} readOnly={chosen.id !== 'custom'} placeholder="https://…/v1" />
            </label>
          )}
          <label>Model
            <input value={model} onChange={(event) => setModel(event.target.value)} placeholder="the model's name, from your provider" autoComplete="off" />
          </label>
          <label>API key
            <input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} autoComplete="off" />
          </label>
          {!complete && (model || apiKey) && <small>Use plain letters, digits and symbols, with no spaces or line breaks.</small>}
          <button className="btn-primary" disabled={!complete}>Use this key</button>
        </form>
      )}

      <h3>Your own agent</h3>
      <p className="ai-note">Claude Code, Codex, Cursor and others can draw on this canvas over MCP, with no key here. It works alongside the chat above.</p>
      <code className="ai-command">claude mcp add --transport http daigram {mcpUrl}</code>
      <p className="ai-note">If this site asks you to sign in, add <code>--header &quot;Authorization: Bearer &lt;access token&gt;&quot;</code> with a token from your account page.</p>
      <p className="ai-note">Or give an agent the skill, and it works through the command line: install it once, and point it at this canvas (with <code>DAIGRAM_HEADERS</code> set to <code>{'{"Authorization":"Bearer <access token>"}'}</code> if this site asks you to sign in).</p>
      <code className="ai-command">npx -y daigram install-skill</code>
      <code className="ai-command">EXPRESS_SERVER_URL={site.origin} CANVAS_ID={canvasId}</code>
    </section>
  )
}
