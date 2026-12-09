export interface OwnModel {
  provider: 'anthropic' | 'openai-compatible'
  baseUrl: string
  model: string
  apiKey: string
}

export type Source = 'server' | 'mine'

export interface Preset {
  id: string
  label: string
  provider: OwnModel['provider']
  baseUrl: string
}

export const PRESETS: Preset[] = [
  { id: 'openai', label: 'OpenAI', provider: 'openai-compatible', baseUrl: 'https://api.openai.com/v1' },
  { id: 'anthropic', label: 'Anthropic', provider: 'anthropic', baseUrl: '' },
  { id: 'openrouter', label: 'OpenRouter', provider: 'openai-compatible', baseUrl: 'https://openrouter.ai/api/v1' },
  { id: 'custom', label: 'Other (OpenAI-compatible)', provider: 'openai-compatible', baseUrl: '' }
]

// A key in browser storage is per-viewer by nature: it stays on this device and is sent only with the chat's own requests.
const OWN_KEY = 'daigram-ai-own'
const SOURCE_KEY = 'daigram-ai-source'

export function loadOwn(): OwnModel | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(OWN_KEY) || 'null')
    const ok = saved && (saved.provider === 'anthropic' || saved.provider === 'openai-compatible') &&
      typeof saved.model === 'string' && typeof saved.apiKey === 'string' && typeof saved.baseUrl === 'string'
    return ok ? saved : null
  } catch { return null }
}

export function saveOwn(own: OwnModel | null): void {
  try {
    if (own) window.localStorage.setItem(OWN_KEY, JSON.stringify(own))
    else window.localStorage.removeItem(OWN_KEY)
  } catch { /* private mode: the key only lasts until the tab closes */ }
}

export function loadSource(): Source {
  try { return window.localStorage.getItem(SOURCE_KEY) === 'mine' ? 'mine' : 'server' } catch { return 'server' }
}

export function saveSource(source: Source): void {
  try { window.localStorage.setItem(SOURCE_KEY, source) } catch { /* per-viewer convenience only */ }
}

// Headers, not a body: the chat history is saved and replayed, and a key must not end up in either.
export const ownHeaders = (own: OwnModel | null): Record<string, string> => own ? {
  'x-ai-provider': own.provider,
  'x-ai-model': own.model,
  'x-ai-key': own.apiKey,
  ...(own.baseUrl ? { 'x-ai-base-url': own.baseUrl } : {})
} : {}
