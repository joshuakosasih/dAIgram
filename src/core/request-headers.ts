import net from 'node:net';

// Optional extra headers for canvas API requests (EXCALIDRAW_HEADERS). Generic: the engine does not know what they are for.

const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
// Tab, space and visible ASCII only.
const VALUE = /^[\t\x20-\x7e]*$/;
// Owned by the HTTP client; fetch drops or mishandles these.
const RESERVED = new Set([
  'host', 'content-length', 'transfer-encoding', 'connection', 'upgrade',
  'te', 'trailer', 'keep-alive', 'proxy-connection',
]);

export function parseExtraHeaders(raw: string | undefined): Record<string, string> {
  const text = (raw ?? '').trim();
  if (!text) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('EXCALIDRAW_HEADERS must be a JSON object of header names to string values, e.g. {"X-Name":"value"}');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('EXCALIDRAW_HEADERS must be a JSON object of header names to string values');
  }
  const out: Record<string, string> = {};
  Object.entries(parsed as Record<string, unknown>).forEach(([name, value], i) => {
    const which = `header #${i + 1}`; // by position: a mistyped name or value may itself be the secret
    if (!TOKEN.test(name)) throw new Error(`EXCALIDRAW_HEADERS: ${which} has an invalid name`);
    if (RESERVED.has(name.toLowerCase())) {
      throw new Error(`EXCALIDRAW_HEADERS: "${name.toLowerCase()}" is managed by the HTTP client and cannot be set`);
    }
    if (typeof value !== 'string') throw new Error(`EXCALIDRAW_HEADERS: ${which} must have a string value`);
    if (!VALUE.test(value)) {
      throw new Error(`EXCALIDRAW_HEADERS: ${which} has a value with control or non-ASCII characters`);
    }
    out[name] = value;
  });
  return out;
}

export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost') return true;
  if (net.isIPv4(h)) return h.startsWith('127.');
  if (net.isIPv6(h)) return h === '::1';
  return false; // 127.evil.com and localhost.evil.com are NOT loopback
}

export function assertExtraHeadersUsable(serverUrl: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const extra = parseExtraHeaders(env.EXCALIDRAW_HEADERS);
  if (Object.keys(extra).length === 0) return extra;
  const target = new URL(serverUrl);
  if (target.protocol !== 'https:' && !isLoopbackHost(target.hostname) && env.EXCALIDRAW_ALLOW_INSECURE_HEADERS !== '1') {
    throw new Error(
      `Refusing to send EXCALIDRAW_HEADERS over plain http to ${target.host}; use https:// ` +
      '(or set EXCALIDRAW_ALLOW_INSECURE_HEADERS=1 on a trusted network)'
    );
  }
  return extra;
}

// Not for the /health probe: that runs before the service is verified.
export async function canvasFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const extra = assertExtraHeadersUsable(url);
  if (Object.keys(extra).length === 0) return fetch(url, init);

  const headers = new Headers(init.headers);
  for (const [name, value] of Object.entries(extra)) if (!headers.has(name)) headers.set(name, value);
  // Redirects are not followed: fetch strips only Authorization/Cookie cross-origin, so other headers would leak.
  const response = await fetch(url, { ...init, headers, redirect: 'manual' });
  if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
    throw new Error(
      `The canvas server answered with a redirect (HTTP ${response.status}); not following it while EXCALIDRAW_HEADERS ` +
      'is set, so the headers cannot leak to another host. Point EXPRESS_SERVER_URL at the final URL.'
    );
  }
  return response;
}
