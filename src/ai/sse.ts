export async function* sseData(response: Response): AsyncGenerator<unknown> {
  if (!response.body) throw new Error('The provider sent no response body');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const parse = (line: string): unknown | undefined => {
    if (!line.startsWith('data:')) return undefined;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return undefined;
    try { return JSON.parse(data); } catch { throw new Error('The provider sent an unreadable stream event'); }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (line.startsWith('data:') && line.slice(5).trim() === '[DONE]') return;
        const payload = parse(line);
        if (payload !== undefined) yield payload;
      }
      if (done) break;
    }
    const last = parse(buffer.replace(/\r$/, ''));
    if (last !== undefined) yield last;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

// A provider can echo the key in an error body, so that text is the one place it is removed.
export const redact = (text: string, key: string): string => (key ? text.split(key).join('[key]') : text);

export async function assertOk(response: Response, provider: string, key: string): Promise<void> {
  if (response.ok) return;
  const body = redact((await response.text().catch(() => '')).slice(0, 500), key);
  throw new Error(`${provider} answered ${response.status}${body ? `: ${body}` : ''}`);
}
