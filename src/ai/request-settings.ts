import type { IncomingHttpHeaders } from 'node:http';

export interface RequestAiSettings {
  provider: 'anthropic' | 'openai-compatible';
  model: string;
  baseUrl?: string;
  apiKey: string;
}

// AI_REQUEST_HOSTS limits where a request's model may live (comma-separated host names; "none" allows no request model).
// Unset, any URL is accepted: right for a server only its owner reaches, wrong for one other people can.
const ANTHROPIC_HOST = 'api.anthropic.com';
const allowedHosts = (env: NodeJS.ProcessEnv): string[] | null => {
  const list = (env.AI_REQUEST_HOSTS ?? '').split(',').map(host => host.trim().toLowerCase()).filter(Boolean);
  return list.length ? list : null;
};

// Node joins a repeated header with a comma; none of these values contains one.
export function headerValue(headers: IncomingHttpHeaders, name: string): string {
  const text = String(headers[name] ?? '').trim();
  if (text.includes(',')) throw new Error(`${name} must be sent once and must not contain a comma`);
  return text;
}

// The caller's own model, sent as headers with the run (never in a body that could be logged or replayed from history).
// All of it or none of it: a half-filled request is refused, not run on the server's model.
export function settingsFromHeaders(headers: IncomingHttpHeaders, env: NodeJS.ProcessEnv = process.env): RequestAiSettings | undefined {
  const value = (name: string): string => headerValue(headers, name);
  const provider = value('x-ai-provider');
  const model = value('x-ai-model');
  const baseUrl = value('x-ai-base-url');
  const apiKey = value('x-ai-key');
  if (!provider && !model && !baseUrl && !apiKey) return undefined;
  if (provider !== 'anthropic' && provider !== 'openai-compatible') throw new Error('X-AI-Provider must be anthropic or openai-compatible');
  if (!model || model.length > 200) throw new Error('X-AI-Model is required and at most 200 characters');
  if (apiKey.length > 500) throw new Error('X-AI-Key is too long');
  if (!baseUrl && provider === 'openai-compatible') throw new Error('X-AI-Base-Url is required for openai-compatible');
  let host = ANTHROPIC_HOST;
  let secure = true;
  if (baseUrl) {
    let url: URL;
    try { url = new URL(baseUrl); } catch { throw new Error('X-AI-Base-Url is not a URL'); }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('X-AI-Base-Url must be http or https');
    if (url.username || url.password) throw new Error('X-AI-Base-Url must not contain credentials');
    host = url.hostname.toLowerCase();
    secure = url.protocol === 'https:';
  }
  const hosts = allowedHosts(env);
  if (hosts?.[0] === 'none') throw new Error('This server does not accept a model sent with the request');
  if (hosts && (!hosts.includes(host) || !secure)) throw new Error(`This server only accepts a model sent with the request at: ${hosts.join(', ')} (https)`);
  return { provider, model, ...(baseUrl ? { baseUrl } : {}), apiKey };
}
