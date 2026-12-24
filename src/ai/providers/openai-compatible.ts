import type { AiProvider, Message } from '../types.js';
import { assertOk, redact, sseData } from '../sse.js';

const toWire = (system: string, messages: Message[]) => [
  { role: 'system', content: system },
  ...messages.flatMap((message): object[] => {
    if (message.role === 'user') {
      const results = message.content.filter(b => b.type === 'tool_result');
      const text = message.content.filter(b => b.type === 'text').map(b => (b as { text: string }).text).join('\n');
      // Content parts only when there is a picture: some servers accept nothing but a string.
      const pictures = message.content.flatMap(b => (b.type === 'image' ? [{ type: 'image_url', image_url: { url: `data:${b.mediaType};base64,${b.data}` } }] : []));
      return [
        ...results.map(b => ({ role: 'tool', tool_call_id: (b as any).toolUseId, content: (b as any).content })),
        ...(pictures.length ? [{ role: 'user', content: [...pictures, { type: 'text', text }] }] : text ? [{ role: 'user', content: text }] : [])
      ];
    }
    const calls = message.content.filter(b => b.type === 'tool_use') as Array<{ id: string; name: string; input: unknown }>;
    const text = message.content.filter(b => b.type === 'text').map(b => (b as { text: string }).text).join('');
    return [{
      role: 'assistant',
      content: text || null,
      ...(calls.length ? { tool_calls: calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input) } })) } : {})
    }];
  })
];

// OpenAI's newer models reject max_tokens, and it only reports usage when asked; every other server still expects
// max_tokens, and some refuse an option they do not know.
const isOpenAi = (baseUrl: string): boolean => new URL(baseUrl).hostname === 'api.openai.com';

export const openaiCompatible = (baseUrl: string, extraBody: Record<string, unknown> = {}): AiProvider => ({
  id: 'openai-compatible',
  async *stream({ model, system, messages, tools, maxTokens, apiKey, signal }) {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify({
        ...extraBody,
        model, [isOpenAi(baseUrl) ? 'max_completion_tokens' : 'max_tokens']: maxTokens, stream: true,
        ...(isOpenAi(baseUrl) ? { stream_options: { include_usage: true } } : {}),
        messages: toWire(system, messages),
        ...(tools.length ? { tools: tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } })) } : {})
      })
    });
    await assertOk(response, 'The model endpoint', apiKey);

    // Servers disagree on indices: some start at 1, some put every call at 0, some send none. A new id starts a new call.
    const calls = new Map<number, { id: string; name: string; args: string }>();
    let last = -1;
    const keyFor = (call: { index?: number; id?: string }): number => {
      const wanted = call.index ?? last;
      const existing = calls.get(wanted);
      if (existing && !(call.id && existing.id && call.id !== existing.id)) return wanted;
      return call.index !== undefined && !calls.has(call.index) ? call.index : Math.max(-1, ...calls.keys()) + 1;
    };
    let finish: string | undefined;
    for await (const raw of sseData(response)) {
      const chunk = raw as any;
      if (chunk.usage) yield { type: 'usage', outputTokens: chunk.usage.completion_tokens ?? 0, reasoningTokens: chunk.usage.completion_tokens_details?.reasoning_tokens };
      if (chunk.error) throw new Error(`The model endpoint: ${redact(String(chunk.error.message ?? JSON.stringify(chunk.error)), apiKey)}`);
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      if (choice.delta?.content) yield { type: 'text', text: choice.delta.content };
      for (const call of choice.delta?.tool_calls ?? []) {
        const key = keyFor(call);
        const entry = calls.get(key) ?? { id: '', name: '', args: '' };
        entry.id ||= call.id ?? '';
        entry.name ||= call.function?.name ?? '';
        entry.args += call.function?.arguments ?? '';
        calls.set(key, entry);
        last = key;
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    }
    if (!finish) throw new Error('The model stream ended before the reply was finished');
    if (finish === 'content_filter') throw new Error('The reply was blocked by the provider\'s content filter');
    if (finish === 'length') { yield { type: 'stop', reason: 'max_tokens' }; return; }
    for (const [n, call] of [...calls.entries()].sort(([a], [b]) => a - b)) {
      const id = call.id || `call_${n}`;
      try { yield { type: 'tool_use', id, name: call.name, input: call.args ? JSON.parse(call.args) : {} }; }
      catch { yield { type: 'tool_use', id, name: call.name, input: {}, invalid: true }; }
    }
    yield { type: 'stop', reason: calls.size ? 'tool_use' : 'end' };
  }
});
