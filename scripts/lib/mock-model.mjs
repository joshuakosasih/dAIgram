// Mock model endpoints for the AI checks: speak the OpenAI chat-completions or the Anthropic messages stream.
import http from 'node:http';

// A mock model endpoint: `script(requestNumber, body)` answers each request with a stream of wire chunks.
export function mockModel(kind, script) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', d => { raw += d; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      seen.push({ url: req.url, headers: req.headers, body });
      const reply = script(seen.length, body);
      const send = () => {
        if (reply.status) { res.writeHead(reply.status, { 'content-type': 'application/json' }); res.end(reply.body); return; }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        if (reply.raw) { res.end(reply.raw); return; }
        for (const chunk of reply.chunks ?? (kind === 'openai' ? openaiChunks(reply) : anthropicChunks(reply))) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        if (kind === 'openai' && !reply.chunks) res.write('data: [DONE]\n\n');
        res.end();
      };
      if (reply.delay) setTimeout(send, reply.delay); else send();
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, seen, close: () => server.close() })));
}
// reply: { text?, tool?: { name, input }, status?, body?, delay?, chunks? (raw wire chunks, no [DONE]), raw? (verbatim body) }
function openaiChunks({ text, tool }) {
  const chunks = [];
  if (text) chunks.push({ choices: [{ delta: { content: text } }] });
  if (tool) {
    const args = JSON.stringify(tool.input);
    chunks.push({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: tool.name, arguments: args.slice(0, 7) } }] } }] });
    chunks.push({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(7) } }] } }] });
  }
  chunks.push({ choices: [{ delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }] });
  chunks.push({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } });
  return chunks;
}
function anthropicChunks({ text, tool }) {
  const chunks = [{ type: 'message_start', message: { usage: { input_tokens: 10 } } }];
  let index = 0;
  if (text) {
    chunks.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
    chunks.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } });
    chunks.push({ type: 'content_block_stop', index });
    index += 1;
  }
  if (tool) {
    const args = JSON.stringify(tool.input);
    chunks.push({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: 'toolu_1', name: tool.name } });
    chunks.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: args.slice(0, 7) } });
    chunks.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: args.slice(7) } });
    chunks.push({ type: 'content_block_stop', index });
  }
  chunks.push({ type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 5 } });
  return chunks;
}

