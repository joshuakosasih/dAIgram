import type { IncomingHttpHeaders } from 'http';

const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

const isLoopbackBind = (host: string): boolean => host === 'localhost' || host === '::1' || host.startsWith('127.');

export function parseAllowedOrigins(value: string | undefined): string[] {
  return (value ?? '').split(',').map((origin) => origin.trim().replace(/\/+$/, '')).filter(Boolean);
}

// Any website can reach a local server (a WebSocket ignores CORS; a rebinding DNS name can point at 127.0.0.1).
// Only the canvas page, listed origins and non-browser clients pass.
export function isTrustedRequest(headers: IncomingHttpHeaders, bindHost: string, allowedOrigins: readonly string[] = []): boolean {
  const origin = headers.origin;
  if (origin && allowedOrigins.includes(origin)) return true;
  const site = headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const host = headers.host ?? '';
  if (origin) {
    try {
      if (new URL(origin).host !== host) return false;
    } catch {
      return false;
    }
  }
  return !isLoopbackBind(bindHost) || LOOPBACK_NAMES.has(host.replace(/:\d+$/, ''));
}
