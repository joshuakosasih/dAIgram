import type { AiProvider, Block, Message, ProviderEvent } from '../types.js';
import { assertOk, redact, sseData } from '../sse.js';

const toWire = (message: Message) => ({
  role: message.role,
  content: message.content.map((block: Block) =>
    block.type === 'text' ? { type: 'text', text: block.text }
    : block.type === 'image' ? { type: 'image', source: { type: 'base64', media_type: block.mediaType, data: block.data } }
    : block.type === 'tool_use' ? { type: 'tool_use', id: block.id, name: block.name, input: block.input }
    : { type: 'tool_result', tool_use_id: block.toolUseId, content: block.content, is_error: block.isError ?? false })
});

export const anthropic = (baseUrl = 'https://api.anthropic.com', extraBody: Record<string, unknown> = {}): AiProvider => ({
  id: 'anthropic',
  async *stream({ model, system, messages, tools, maxTokens, apiKey, signal }) {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/v1/messages`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        ...extraBody,
        model, system, max_tokens: maxTokens, stream: true,
        messages: messages.map(toWire),
        tools: tools.map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema }))
      })
    });
    await assertOk(response, 'Anthropic', apiKey);

    const pending = new Map<number, { id: string; name: string; json: string }>();
    let stopped = false;
    for await (const raw of sseData(response)) {
      const event = raw as any;
      if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
        pending.set(event.index, { id: event.content_block.id, name: event.content_block.name, json: '' });
      } else if (event.type === 'content_block_delta') {
        if (event.delta?.type === 'text_delta') yield { type: 'text', text: event.delta.text } satisfies ProviderEvent;
        else if (event.delta?.type === 'input_json_delta') {
          const call = pending.get(event.index);
          if (call) call.json += event.delta.partial_json;
        }
      } else if (event.type === 'content_block_stop' && pending.has(event.index)) {
        const call = pending.get(event.index)!;
        pending.delete(event.index);
        yield toolUse(call.id, call.name, call.json);
      } else if (event.type === 'message_delta') {
        if (event.usage?.output_tokens !== undefined) yield { type: 'usage', outputTokens: event.usage.output_tokens };
        const reason = event.delta?.stop_reason;
        if (reason === 'refusal') throw new Error('The model declined to answer');
        if (reason === 'pause_turn') throw new Error('The model paused the turn (pause_turn), which is not supported');
        stopped = true;
        yield { type: 'stop', reason: reason === 'tool_use' ? 'tool_use' : reason === 'max_tokens' ? 'max_tokens' : 'end' };
      } else if (event.type === 'error') {
        throw new Error(`Anthropic: ${redact(event.error?.message ?? 'stream error', apiKey)}`);
      }
    }
    if (!stopped) throw new Error('The Anthropic stream ended before the reply was finished');
  }
});

function toolUse(id: string, name: string, json: string): ProviderEvent {
  try { return { type: 'tool_use', id, name, input: json ? JSON.parse(json) : {} }; }
  catch { return { type: 'tool_use', id, name, input: {}, invalid: true }; }
}
