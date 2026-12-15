import type { IncomingHttpHeaders } from 'node:http';
import type { Toolkit } from './tools.js';
import type { ToolSpec } from './types.js';

export interface HostTools {
  url: string;
  token?: string;
}

// A host that embeds the canvas can add tools to a run: GET <url>/tools lists them, POST <url>/call runs one. Core knows nothing
// of what they do. Their names get this prefix, so a host can never shadow a canvas tool.
const PREFIX = 'host_';
const MAX_TOOLS = 20;
const MAX_DESCRIPTION = 2000;
const MAX_BODY_BYTES = 200_000;
const TIMEOUT_MS = 30_000;
const NAME = /^[a-z][a-z0-9_]{0,39}$/;

// AI_TOOL_HOSTS (comma-separated, each `host` or `host:port`) says where tools may come from. Unset, a request cannot bring any:
// unlike a model, a tool host is called with whatever the model decides to send, so only an address the operator named is used,
// port included: another service on the same machine is not the one that was named.
export function hostToolsFromHeaders(headers: IncomingHttpHeaders, env: NodeJS.ProcessEnv = process.env): HostTools | undefined {
  const value = (name: string): string => {
    const text = String(headers[name] ?? '').trim();
    if (text.includes(',')) throw new Error(`${name} must be sent once and must not contain a comma`);
    return text;
  };
  const url = value('x-ai-tools-url');
  const token = value('x-ai-tools-token');
  if (!url && !token) return undefined;
  if (!url) throw new Error('X-AI-Tools-Token needs X-AI-Tools-Url');
  if (token.length > 500) throw new Error('X-AI-Tools-Token is too long');
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error('X-AI-Tools-Url is not a URL'); }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('X-AI-Tools-Url must be http or https');
  if (parsed.username || parsed.password || /[?#]/.test(url)) throw new Error('X-AI-Tools-Url must not contain credentials, a query or a fragment');
  const hosts = (env.AI_TOOL_HOSTS ?? '').split(',').map(host => host.trim().toLowerCase()).filter(Boolean);
  if (hosts.length === 0) throw new Error('This server does not accept tools sent with the request');
  // `host` leaves out a port that is the scheme's own, so an entry may name it either way.
  const named = [parsed.host, `${parsed.hostname}:${parsed.port || (parsed.protocol === 'https:' ? 443 : 80)}`].map(entry => entry.toLowerCase());
  if (!hosts.some(entry => named.includes(entry))) throw new Error(`This server only accepts tools from: ${hosts.join(', ')}`);
  return { url: url.replace(/\/+$/, ''), ...(token ? { token } : {}) };
}

async function exchange(host: HostTools, path: string, body?: unknown, stop?: AbortSignal): Promise<Record<string, unknown>> {
  // A redirect could lead anywhere, past the list of hosts.
  const response = await fetch(`${host.url}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    redirect: 'error',
    signal: stop ? AbortSignal.any([stop, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(host.token ? { Authorization: `Bearer ${host.token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  if (!response.ok) throw new Error(`the tool host answered ${response.status}`);
  const reader = response.body?.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BODY_BYTES) { await reader.cancel(); throw new Error('the tool host answered with more than 200 KB'); }
    chunks.push(Buffer.from(value));
  }
  let parsed: unknown;
  // A parse error would quote the start of what the host sent.
  try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('the tool host did not answer with JSON'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('the tool host did not answer with a JSON object');
  return parsed as Record<string, unknown>;
}

/** The host's tools, listed now. Throws when they cannot be: a run that expects them must not start without them. */
export async function loadHostTools(host: HostTools): Promise<{ specs: ToolSpec[]; call(name: string, args: Record<string, unknown>, stop?: AbortSignal): ReturnType<Toolkit['call']>; owns(name: string): boolean }> {
  const specs: ToolSpec[] = [];
  try {
    const { tools } = await exchange(host, '/tools');
    if (!Array.isArray(tools) || tools.length > MAX_TOOLS) throw new Error(`"tools" must be a list of at most ${MAX_TOOLS}`);
    for (const tool of tools as Array<Record<string, unknown>>) {
      const schema = tool.inputSchema as Record<string, unknown> | undefined;
      if (typeof tool.name !== 'string' || !NAME.test(tool.name)) throw new Error('a tool needs a name of lowercase letters, digits and underscores');
      if (typeof tool.description !== 'string' || tool.description.length > MAX_DESCRIPTION) throw new Error(`the tool "${tool.name}" needs a description of at most ${MAX_DESCRIPTION} characters`);
      if (!schema || typeof schema !== 'object' || schema.type !== 'object') throw new Error(`the tool "${tool.name}" needs an inputSchema of type object`);
      if (specs.some(spec => spec.name === PREFIX + tool.name)) throw new Error(`the tool "${tool.name}" is listed twice`);
      specs.push({ name: PREFIX + tool.name, description: tool.description, inputSchema: schema });
    }
  } catch (error) {
    throw new Error(`The tools could not be loaded: ${(error as Error).message}`);
  }
  const owns = (name: string): boolean => specs.some(spec => spec.name === name);
  return {
    specs,
    owns,
    async call(name, args, stop) {
      if (!owns(name)) throw new Error(`The tool "${name}" is not available.`);
      const { text, isError } = await exchange(host, '/call', { name: name.slice(PREFIX.length), arguments: args }, stop);
      if (typeof text !== 'string') throw new Error('the tool host answered without text');
      return { text, isError: isError === true };
    }
  };
}
