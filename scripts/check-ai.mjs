#!/usr/bin/env node
// AI runner checks: the real provider adapters against local mock servers, loopback only.
// Run after `npm run build:server`: node scripts/check-ai.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mockModel } from './lib/mock-model.mjs';
import { freePort } from './lib/free-port.mjs';

const failures = [];
async function check(name, fn) {
  try { await fn(); process.stdout.write(`ok   ${name}\n`); }
  catch (error) { failures.push(name); process.stdout.write(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 14).join('\n     ') ?? error.message}\n`); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

const port = await freePort();
const canvas = spawn(process.execPath, ['dist/server.js'], { env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: String(port), LOG_LEVEL: 'error' }, stdio: 'ignore' });
for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* starting */ } await sleep(200); }
const base = `http://127.0.0.1:${port}`;
const reset = async (elements = []) => { await fetch(`${base}/api/elements/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements }) }); };
const live = async () => (await (await fetch(`${base}/api/elements`)).json()).elements.filter(e => !e.isDeleted);

const KEY = 'sk-test-secret-123';
const cli = (args, env) => new Promise(resolve => {
  const child = spawn(process.execPath, ['dist/bin.js', ...args], { env: { PATH: process.env.PATH, EXPRESS_SERVER_URL: base, DAIGRAM_NO_AUTOSTART: '1', ...env } });
  let stdout = ''; let stderr = '';
  child.stdout.on('data', d => { stdout += d; });
  child.stderr.on('data', d => { stderr += d; });
  child.on('close', code => resolve({ code, stdout, stderr }));
});
const openaiEnv = (url, extra = {}) => ({ AI_PROVIDER: 'openai-compatible', AI_BASE_URL: url, AI_MODEL: 'test-model', AI_API_KEY: KEY, ...extra });
const box = { id: 'ai1', type: 'rectangle', x: 10, y: 10, width: 100, height: 50 };

await check('OpenAI-compatible: the model draws through a tool call, and the key stays out of everything it sees', async () => {
  await reset();
  const mock = await mockModel('openai', n => n === 1 ? { tool: { name: 'batch_create_elements', input: { elements: [box] } } } : { text: 'Added a box.' });
  const out = await cli(['ai', 'ask', 'draw a box'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stdout, /Added a box\./);
  assert.ok((await live()).some(e => e.id === 'ai1'), 'the shape is on the canvas');
  assert.equal(mock.seen.length, 2);
  assert.equal(mock.seen[0].headers.authorization, `Bearer ${KEY}`);
  const names = mock.seen[0].body.tools.map(t => t.function.name);
  assert.ok(names.includes('describe_scene') && names.includes('batch_create_elements'));
  for (const blocked of ['clear_canvas', 'delete_frame', 'export_scene', 'import_scene', 'restore_snapshot']) assert.ok(!names.includes(blocked), `${blocked} is not offered`);
  const toolMessage = mock.seen[1].body.messages.find(m => m.role === 'tool');
  assert.equal(toolMessage.tool_call_id, 'call_1');
  assert.ok(!JSON.stringify(mock.seen[1].body).includes(KEY), 'the key is not in the conversation');
  assert.ok(!out.stdout.includes(KEY) && !out.stderr.includes(KEY));
});

await check('Anthropic: the same flow, key in x-api-key', async () => {
  await reset();
  const mock = await mockModel('anthropic', n => n === 1 ? { tool: { name: 'batch_create_elements', input: { elements: [box] } } } : { text: 'Added a box.' });
  const out = await cli(['ai', 'ask', 'draw a box'], { AI_PROVIDER: 'anthropic', AI_BASE_URL: mock.url, AI_MODEL: 'test-model', AI_API_KEY: KEY });
  mock.close();
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stdout, /Added a box\./);
  assert.ok((await live()).some(e => e.id === 'ai1'));
  assert.equal(mock.seen[0].url, '/v1/messages');
  assert.equal(mock.seen[0].headers['x-api-key'], KEY);
  assert.ok(!mock.seen[0].body.tools.some(t => t.name === 'clear_canvas'));
  const result = mock.seen[1].body.messages.at(-1).content[0];
  assert.deepEqual([result.type, result.tool_use_id], ['tool_result', 'toolu_1']);
});

await check('a tool outside the allowlist is refused, and the canvas is untouched', async () => {
  await reset([{ id: 'keep', type: 'rectangle', x: 0, y: 0, width: 50, height: 50 }]);
  const mock = await mockModel('openai', n => n === 1 ? { tool: { name: 'clear_canvas', input: {} } } : { text: 'ok' });
  const out = await cli(['ai', 'ask', 'wipe it'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 0, out.stderr);
  assert.deepEqual((await live()).map(e => e.id), ['keep']);
  assert.match(mock.seen[1].body.messages.find(m => m.role === 'tool').content, /not available/);
});

await check('the step cap ends a model that keeps calling tools', async () => {
  await reset();
  const mock = await mockModel('openai', () => ({ tool: { name: 'list_frames', input: {} } }));
  const out = await cli(['ai', 'ask', 'loop'], openaiEnv(mock.url, { AI_MAX_STEPS: '2' }));
  mock.close();
  assert.equal(out.code, 1);
  assert.match(out.stderr, /Stopped after 2 steps/);
  assert.equal(mock.seen.length, 2);
});

await check('a provider error is reported without the key', async () => {
  const mock = await mockModel('openai', () => ({ status: 401, body: JSON.stringify({ error: { message: `bad key ${KEY}` } }) }));
  const out = await cli(['ai', 'ask', 'hi'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 1);
  assert.match(out.stderr, /401/);
  assert.ok(!out.stderr.includes(KEY) && !out.stdout.includes(KEY), 'the key is scrubbed from the error');
});

const { anthropic } = await import('../dist/ai/providers/anthropic.js');
const { openaiCompatible } = await import('../dist/ai/providers/openai-compatible.js');
const { runConversation: run } = await import('../dist/ai/runner.js');

await check('each provider sends a picture in its own format, on every step, and a refusal of it is explained', async () => {
  const picture = { mediaType: 'image/jpeg', data: '/9j/AAAA' };
  const options = provider => ({ provider, model: 'm', system: 's', tools: [], callTool: async () => ({ text: 'ok', isError: false }), resolver: { resolve: async () => KEY }, maxSteps: 3, maxOutputTokens: 100, picture });
  const all = async gen => { const out = []; for await (const e of gen) out.push(e); return out; };
  for (const [kind, make, expected] of [
    ['openai', url => openaiCompatible(url), [{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/AAAA' } }, { type: 'text', text: 'go' }]],
    ['anthropic', url => anthropic(url), [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/AAAA' } }, { type: 'text', text: 'go' }]]
  ]) {
    const mock = await mockModel(kind, n => (n === 1 ? { tool: { name: 't', input: {} } } : { text: 'done' }));
    await all(run('go', options(make(mock.url))));
    mock.close();
    assert.equal(mock.seen.length, 2);
    for (const { body } of mock.seen) assert.deepEqual(body.messages.find(m => m.role === 'user').content, expected, kind);
  }
  const blind = await mockModel('openai', () => ({ status: 400, body: JSON.stringify({ error: { message: 'unknown variant `image_url`, expected `text`' } }) }));
  const refused = await all(run('go', options(openaiCompatible(blind.url))));
  assert.match(refused.at(-1).message, /may not be able to see images.*400.*image_url/s);
  const plain = await all(run('go', { ...options(openaiCompatible(blind.url)), picture: undefined }));
  assert.doesNotMatch(plain.at(-1).message, /see images/);
  blind.close();
  for (const [status, text] of [[429, 'image quota exceeded'], [401, 'no access to vision'], [403, 'no access to vision'], [408, 'image upload timed out'], [400, 'context too long for `Llama-Vision`']]) {
    const mock = await mockModel('openai', () => ({ status, body: JSON.stringify({ error: { message: text } }) }));
    const failed = await all(run('go', { ...options(openaiCompatible(mock.url)), model: 'llama-vision' }));
    mock.close();
    assert.match(failed.at(-1).message, new RegExp(String(status)));
    assert.doesNotMatch(failed.at(-1).message, /see images/, `${status} ${text}`);
  }
  const later = await mockModel('openai', n => (n === 1 ? { tool: { name: 't', input: {} } } : { status: 400, body: 'image too old' }));
  const failed = await all(run('go', options(openaiCompatible(later.url))));
  later.close();
  assert.match(failed.at(-1).message, /400.*image too old/s);
  assert.doesNotMatch(failed.at(-1).message, /see images/);
});

await check('without configuration the command says what to set', async () => {
  const out = await cli(['ai', 'ask', 'hi'], {});
  assert.equal(out.code, 1);
  assert.match(out.stderr, /AI is not configured: set AI_PROVIDER/);
  const missingKey = await cli(['ai', 'ask', 'hi'], { AI_PROVIDER: 'anthropic', AI_MODEL: 'm' });
  assert.match(missingKey.stderr, /set AI_API_KEY/);
});

const { runConversation } = await import('../dist/ai/runner.js');
const scripted = (steps) => { let n = 0; return { id: 'fake', async *stream() { yield* steps[n++](); } }; };
const baseOptions = (provider, extra = {}) => ({ provider, model: 'm', system: 's', tools: [], callTool: async () => ({ text: 'ok', isError: false }), resolver: { resolve: async () => KEY }, maxSteps: 5, maxOutputTokens: 100, ...extra });
const collect = async gen => { const events = []; for await (const e of gen) events.push(e); return events; };

await check('Stop ends a run between tool calls, and the cancellation is not an error', async () => {
  const abort = new AbortController();
  const provider = scripted([async function* () { yield { type: 'tool_use', id: 'a', name: 't', input: {} }; yield { type: 'stop', reason: 'tool_use' }; }]);
  const events = await collect(runConversation('go', baseOptions(provider, { signal: abort.signal, callTool: async () => { abort.abort(); return { text: 'ok', isError: false }; } })));
  assert.deepEqual(events.at(-1), { type: 'done', steps: 1, stopped: true });
  assert.ok(!events.some(e => e.type === 'error'));
});

await check('tool failures reach the model, and huge results are truncated', async () => {
  const provider = scripted([
    async function* () { yield { type: 'tool_use', id: 'a', name: 'big', input: {} }; yield { type: 'tool_use', id: 'b', name: 'boom', input: {} }; yield { type: 'stop', reason: 'tool_use' }; },
    async function* () { yield { type: 'text', text: 'done' }; yield { type: 'stop', reason: 'end' }; }
  ]);
  const seen = [];
  const wrapped = { ...provider, async *stream(req) { seen.push(structuredClone(req.messages)); yield* provider.stream(req); } };
  const events = await collect(runConversation('go', baseOptions(wrapped, {
    callTool: async name => { if (name === 'boom') throw new Error('exploded'); return { text: 'x'.repeat(50000), isError: false }; }
  })));
  assert.deepEqual(events.filter(e => e.type === 'tool'), [{ type: 'tool', name: 'big', isError: false }, { type: 'tool', name: 'boom', isError: true, detail: 'exploded' }]);
  const results = seen[1].at(-1).content;
  assert.ok(results[0].content.length < 20100 && /truncated/.test(results[0].content));
  assert.deepEqual([results[1].isError, results[1].content], [true, 'exploded']);
});

await check('a call repeated with the same result is told it changed nothing; a different result, or other arguments, is not', async () => {
  const call = (id, name, input) => async function* () { yield { type: 'tool_use', id, name, input }; yield { type: 'stop', reason: 'tool_use' }; };
  const provider = scripted([call('a', 'route', { ids: ['x'] }), call('b', 'route', { ids: ['x'] }), call('c', 'route', { ids: ['y'] }), call('d', 'route', { ids: ['x'] }),
    async function* () { yield { type: 'text', text: 'done' }; yield { type: 'stop', reason: 'end' }; }]);
  const seen = [];
  const wrapped = { ...provider, async *stream(req) { seen.push(structuredClone(req.messages)); yield* provider.stream(req); } };
  let n = 0;
  await collect(runConversation('go', baseOptions(wrapped, { maxSteps: 8, callTool: async () => ({ text: ++n === 4 ? 'changed' : 'same', isError: false }) })));
  const result = step => seen[step].at(-1).content[0].content;
  assert.equal(result(1), 'same', 'the first call is not remarked on');
  assert.match(result(2), /same call with the same result.*changed nothing/s, 'the repeat is');
  assert.equal(result(3), 'same', 'other arguments are a different call');
  assert.equal(result(4), 'changed', 'the same call with a new result is not');

  // A big read is the likeliest to be repeated: the hint must survive the cut that keeps the result short.
  const big = scripted([call('a', 'read', {}), call('b', 'read', {}), async function* () { yield { type: 'text', text: 'done' }; yield { type: 'stop', reason: 'end' }; }]);
  const bigSeen = [];
  const bigWrapped = { ...big, async *stream(req) { bigSeen.push(structuredClone(req.messages)); yield* big.stream(req); } };
  await collect(runConversation('go', baseOptions(bigWrapped, { callTool: async () => ({ text: 'x'.repeat(50000), isError: false }) })));
  const repeated = bigSeen[2].at(-1).content[0].content;
  assert.ok(repeated.length < 20200 && /truncated/.test(repeated) && /changed nothing/.test(repeated));
});

await check('a reply cut off by the token limit explains how to raise it', async () => {
  const mock = await mockModel('openai', () => ({ chunks: [
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'batch_create_elements', arguments: '{"elements":[{"ty' } }] } }] },
    { choices: [{ delta: {}, finish_reason: 'length' }] }
  ] }));
  const out = await cli(['ai', 'ask', 'big'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 1);
  assert.match(out.stderr, /AI_MAX_OUTPUT_TOKENS/);
  assert.ok(!/SyntaxError|JSON/.test(out.stderr));
});

await check('malformed tool arguments go back to the model instead of ending the run', async () => {
  const mock = await mockModel('openai', n => n === 1
    ? { chunks: [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'list_frames', arguments: '{"oops' } }] } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }] }
    : { text: 'fixed' });
  const out = await cli(['ai', 'ask', 'x'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 0, out.stderr);
  assert.match(mock.seen[1].body.messages.find(m => m.role === 'tool').content, /not valid JSON/);
});

await check('a stream that ends before the reply is finished is an error, not a finished turn', async () => {
  const mock = await mockModel('openai', () => ({ chunks: [{ choices: [{ delta: { content: 'half a sent' } }] }] }));
  const out = await cli(['ai', 'ask', 'x'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 1);
  assert.match(out.stderr, /ended before the reply was finished/);
});

await check('parallel tool calls without an index stay separate', async () => {
  const call = id => ({ id, function: { name: 'list_frames', arguments: '{}' } });
  const mock = await mockModel('openai', n => n === 1
    ? { chunks: [{ choices: [{ delta: { tool_calls: [call('a'), call('b')] } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }] }
    : { text: 'ok' });
  const out = await cli(['ai', 'ask', 'x'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 0, out.stderr);
  assert.deepEqual(mock.seen[1].body.messages.filter(m => m.role === 'tool').map(m => m.tool_call_id), ['a', 'b']);
});

await check('OpenAI itself gets max_completion_tokens, other servers get max_tokens', async () => {
  const { openaiCompatible } = await import('../dist/ai/providers/openai-compatible.js');
  const realFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return new Response('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n', { status: 200 }); };
  try {
    for (const base of ['https://api.openai.com/v1', 'http://localhost:11434/v1']) {
      for await (const _ of openaiCompatible(base).stream({ model: 'm', system: 's', messages: [], tools: [], maxTokens: 50, apiKey: 'k' })) { /* drain */ }
    }
  } finally { globalThis.fetch = realFetch; }
  assert.deepEqual([sent[0].max_completion_tokens, sent[0].max_tokens], [50, undefined]);
  assert.deepEqual([sent[0].stream_options, sent[1].stream_options], [{ include_usage: true }, undefined], 'usage is requested from OpenAI only');
  assert.deepEqual([sent[1].max_tokens, sent[1].max_completion_tokens], [50, undefined]);
});

await check('with --frame the model is held to that frame: it cannot delete outside it or add frames', async () => {
  const f = (id, name, x) => ({ id, type: 'frame', name, x, y: 0, width: 800, height: 500 });
  await reset([f('fa', 'Alpha', 0), f('fb', 'Beta', 1200), { id: 'in-b', type: 'rectangle', x: 1300, y: 100, width: 50, height: 50, frameId: 'fb' }]);
  const mock = await mockModel('openai', n => n === 1 ? { tool: { name: 'delete_element', input: { id: 'in-b' } } }
    : n === 2 ? { tool: { name: 'batch_create_elements', input: { frame: 'Beta', elements: [{ id: 'mine', type: 'rectangle', x: 10, y: 10, width: 40, height: 40 }] } } }
    : { text: 'ok' });
  const out = await cli(['ai', 'ask', '--frame', 'Alpha', 'tidy'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 0, out.stderr);
  const names = mock.seen[0].body.tools.map(t => t.function.name);
  assert.ok(!names.includes('add_frame') && !names.includes('add_comment') && names.includes('delete_element'));
  assert.match(mock.seen[1].body.messages.find(m => m.role === 'tool').content, /not on frame "Alpha"/);
  const els = await live();
  assert.ok(els.some(e => e.id === 'in-b'), 'the element on another frame is untouched');
  const mine = els.find(e => e.id === 'mine');
  assert.equal(mine.frameId, 'fa', 'the frame argument was forced to the scope');
  assert.equal(mine.x, 10, 'positions are relative to Alpha, which sits at 0');
});

await check('the canvas server an ai ask starts does not inherit the model key', async () => {
  const { serverEnvironment } = await import('../dist/core/spawn.js');
  process.env.AI_API_KEY = KEY;
  process.env.AI_MODEL = 'm';
  try {
    const env = serverEnvironment();
    assert.ok(env.PATH, 'the rest of the environment is kept');
    assert.deepEqual(Object.keys(env).filter(k => k.startsWith('AI_')), []);
  } finally { delete process.env.AI_API_KEY; delete process.env.AI_MODEL; }
});

await check('in a frame the model cannot create frames or bind an arrow (new or existing) to a shape outside it', async () => {
  const f = (id, name, x) => ({ id, type: 'frame', name, x, y: 0, width: 800, height: 500 });
  await reset([f('fa', 'Alpha', 0), f('fb', 'Beta', 1200), { id: 'in-b', type: 'rectangle', x: 1300, y: 100, width: 50, height: 50, frameId: 'fb' }, { id: 'arr0', type: 'arrow', x: 5, y: 5, points: [[0, 0], [40, 0]], frameId: 'fa' }]);
  const mock = await mockModel('openai', n => n === 1 ? { tool: { name: 'batch_create_elements', input: { elements: [{ type: 'frame', name: 'Sneaky', x: 0, y: 0, width: 100, height: 100 }] } } }
    : n === 2 ? { tool: { name: 'batch_create_elements', input: { elements: [{ id: 'arr', type: 'arrow', x: 0, y: 0, endElementId: 'in-b' }] } } }
    : n === 3 ? { tool: { name: 'update_element', input: { id: 'arr0', endElementId: 'in-b' } } }
    : { text: 'ok' });
  const out = await cli(['ai', 'ask', '--frame', 'Alpha', 'go'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 0, out.stderr);
  const tools = mock.seen.at(-1).body.messages.filter(m => m.role === 'tool').map(m => m.content);
  assert.match(tools[0], /Frames cannot be created inside a frame/);
  assert.match(tools[1], /not on this frame/);
  assert.match(tools[2], /not on this frame/, 'an existing arrow cannot be rebound outside the frame either');
  assert.deepEqual((await live()).map(e => e.id).sort(), ['arr0', 'fa', 'fb', 'in-b']);
});

await check('an element id cannot climb out of its canvas, to read or delete another one', async () => {
  await reset();
  const post = async (path, body) => (await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  const other = (await post('/api/canvases', { name: 'climb-target' })).canvas.id;
  await post(`/c/${other}/api/elements`, { id: 'climb', type: 'text', x: 0, y: 0, text: 'NOT YOURS' });
  const ids = [`../../c/${other}/api/elements/climb`, `../../api/canvases/${other}`, '..'];
  const calls = ids.flatMap(id => [['get_element', { id }], ['update_element', { id, text: 'x' }], ['delete_element', { id }]]);
  const mock = await mockModel('openai', n => (calls[n - 1] ? { tool: { name: calls[n - 1][0], input: calls[n - 1][1] } } : { text: 'ok' }));
  const out = await cli(['ai', 'ask', 'escape'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 0, out.stderr);
  assert.ok(!JSON.stringify(mock.seen.at(-1).body).includes('NOT YOURS'));
  const listed = (await (await fetch(`${base}/api/canvases`)).json()).canvases.map(c => c.id);
  assert.ok(listed.includes(other), 'the other canvas is still there');
  assert.equal((await (await fetch(`${base}/c/${other}/api/elements`)).json()).elements[0].text, 'NOT YOURS');
});

await check('an added message joins the tool results in one user turn for Anthropic, and at the step cap is reported unread', async () => {
  const { Inbox } = await import('../dist/ai/runner.js');
  const inbox = new Inbox();
  const mock = await mockModel('anthropic', () => ({ tool: { name: 't', input: {} } }));
  const out = [];
  const options = { provider: anthropic(mock.url), model: 'm', system: 's', tools: [], callTool: async () => { inbox.add('more'); return { text: 'ok', isError: false }; }, resolver: { resolve: async () => KEY }, maxSteps: 2, maxOutputTokens: 100, inbox };
  for await (const event of run('go', options)) out.push(event);
  mock.close();
  const messages = mock.seen[1].body.messages;
  assert.deepEqual(messages.map(m => m.role), ['user', 'assistant', 'user']);
  assert.deepEqual(messages[2].content.map(b => b.type), ['tool_result', 'text']);
  assert.deepEqual(out.filter(e => e.type === 'steer').map(e => e.read), [true, false]);
  assert.match(out.at(-1).message, /Stopped after 2 steps/);
  assert.match(inbox.add('late'), /ending/);
});

await check('an element id that spells a route acts on that element only, also from inside a frame', async () => {
  const words = ['batch', 'clear', 'CLEAR', 'from-mermaid', 'order', 'route', 'Search', 'select', 'sync'];
  for (const frame of [undefined, 'Alpha']) {
    const inFrame = frame ? { frameId: 'fa' } : {};
    await reset([{ id: 'fa', type: 'frame', name: 'Alpha', x: 0, y: 0, width: 900, height: 900 }, { id: 'keep', type: 'rectangle', x: 20, y: 20, width: 30, height: 30, ...inFrame },
      ...words.map((id, i) => ({ id, type: 'rectangle', x: 20 + 60 * i, y: 200, width: 30, height: 30, ...inFrame }))]);
    const calls = words.flatMap(id => [['get_element', { id }], ['update_element', { id, strokeColor: '#e03131' }], ['delete_element', { id }]]);
    const mock = await mockModel('openai', n => (calls[n - 1] ? { tool: { name: calls[n - 1][0], input: calls[n - 1][1] } } : { text: 'ok' }));
    const out = await cli(['ai', 'ask', 'go', ...(frame ? ['--frame', frame] : [])], openaiEnv(mock.url, { AI_MAX_STEPS: '40' }));
    mock.close();
    assert.equal(out.code, 0, out.stderr);
    const results = mock.seen.at(-1).body.messages.filter(m => m.role === 'tool').map(m => m.content);
    words.forEach((id, i) => assert.match(results[i * 3], new RegExp(`"id": "${id}"`), `get ${id} (${frame ?? 'no frame'})`));
    assert.deepEqual((await live()).map(e => e.id).sort(), ['fa', 'keep'], frame ?? 'no frame');
  }
});

await check('the toolkit refuses a tool outside its allowlist by itself', async () => {
  const { createToolkit } = await import('../dist/ai/tools.js');
  await assert.rejects(createToolkit().call('clear_canvas', {}), /not available/);
  await assert.rejects(createToolkit('Alpha').call('add_frame', { name: 'x' }), /not available/);
});

await check('tool calls numbered from 1 are assembled, not split', async () => {
  const mock = await mockModel('openai', n => n === 1
    ? { chunks: [
        { choices: [{ delta: { tool_calls: [{ index: 1, id: 'c1', function: { name: 'list_frames', arguments: '{' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 1, function: { arguments: '}' } }] } }] },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }] }
    : { text: 'ok' });
  const out = await cli(['ai', 'ask', 'x'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 0, out.stderr);
  assert.equal(mock.seen[1].body.messages.filter(m => m.role === 'tool').length, 1);
});

await check('an Anthropic refusal is reported, not treated as an empty answer', async () => {
  const mock = await mockModel('anthropic', () => ({ chunks: [
    { type: 'message_start', message: {} },
    { type: 'message_delta', delta: { stop_reason: 'refusal' }, usage: { output_tokens: 1 } }
  ] }));
  const out = await cli(['ai', 'ask', 'x'], { AI_PROVIDER: 'anthropic', AI_BASE_URL: mock.url, AI_MODEL: 'm', AI_API_KEY: KEY });
  mock.close();
  assert.equal(out.code, 1);
  assert.match(out.stderr, /declined to answer/);
});

await check('an unreadable stream event is explained, not shown as a JSON error', async () => {
  const mock = await mockModel('openai', () => ({ raw: 'data: this is not json\n\n' }));
  const out = await cli(['ai', 'ask', 'x'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 1);
  assert.match(out.stderr, /unreadable stream event/);
  assert.ok(!/Unexpected token/.test(out.stderr));
});

await check('in a frame every tool is held to it: reads, updates, ids and list_frames included', async () => {
  const f = (id, name, x) => ({ id, type: 'frame', name, x, y: 0, width: 800, height: 500 });
  const r = (id, x, frameId) => ({ id, type: 'rectangle', x, y: 100, width: 50, height: 50, frameId });
  await reset([f('fa', 'Alpha', 0), f('fb', 'Beta', 1200), r('in-a', 20, 'fa'), r('in-b', 1300, 'fb')]);
  const calls = [
    { name: 'update_element', input: { id: 'in-b', x: 5 } },
    { name: 'update_element', input: { id: 'in-a', x: 70, frameId: 'fb' } },
    { name: 'get_element', input: { id: 'in-b' } },
    { name: 'query_elements', input: {} },
    { name: 'batch_create_elements', input: { elements: [{ id: 'in-b', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }] } }
  ];
  const mock = await mockModel('openai', n => n <= calls.length ? { tool: calls[n - 1] } : { text: 'ok' });
  const out = await cli(['ai', 'ask', '--frame', 'Alpha', 'go'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 0, out.stderr);
  assert.ok(!mock.seen[0].body.tools.some(t => t.function.name === 'list_frames'), 'other frames are not listed');
  const results = mock.seen.at(-1).body.messages.filter(m => m.role === 'tool').map(m => m.content);
  assert.match(results[0], /not on frame "Alpha"/);
  assert.match(results[2], /not on frame "Alpha"/);
  assert.ok(!results[3].includes('in-b') && results[3].includes('in-a'), 'a query sees only this frame');
  assert.match(results[4], /already exists/);
  const els = await live();
  assert.equal(els.find(e => e.id === 'in-b').x, 1300, 'the other frame is untouched');
  const mine = els.find(e => e.id === 'in-a');
  assert.deepEqual([mine.x, mine.frameId], [70, 'fa'], 'moved inside the frame, and not re-parented');
});

await check('the model gets the bulk, routing and layout-check tools, and in a frame they are held to it', async () => {
  const f = (id, name, x) => ({ id, type: 'frame', name, x, y: 0, width: 800, height: 500 });
  const r = (id, x, frameId) => ({ id, type: 'rectangle', x, y: 100, width: 50, height: 50, frameId });
  await reset([f('fa', 'Alpha', 0), f('fb', 'Beta', 1200), r('in-a', 20, 'fa'), r('in-b', 1300, 'fb'), r('in-b2', 1400, 'fb'),
    { id: 'arrow-b', type: 'arrow', x: 1352, y: 125, width: 44, height: 0, points: [[0, 0], [44, 0]], start: { id: 'in-b' }, end: { id: 'in-b2' }, frameId: 'fb' }]);
  const calls = [
    { name: 'delete_elements', input: { ids: ['in-b'] } },
    { name: 'move_elements', input: { ids: ['in-b'], dx: 5, dy: 0 } },
    { name: 'reorder_elements', input: { ids: ['in-b'], to: 'back' } },
    { name: 'duplicate_elements', input: { elementIds: ['in-b'] } },
    { name: 'route_arrows', input: { ids: [] } },
    { name: 'route_arrows', input: { ids: ['arrow-b'] } },
    { name: 'move_elements_to_frame', input: { ids: ['in-b'], frame: 'Alpha' } },
    { name: 'move_elements', input: { ids: ['in-a'], dx: 10, dy: 0 } },
    { name: 'duplicate_elements', input: { elementIds: ['in-a'], offsetX: 0, offsetY: 100 } },
    { name: 'check_layout', input: {} }
  ];
  const mock = await mockModel('openai', n => n <= calls.length ? { tool: calls[n - 1] } : { text: 'ok' });
  const out = await cli(['ai', 'ask', '--frame', 'Alpha', 'go'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 0, out.stderr);
  const offered = mock.seen[0].body.tools.map(t => t.function.name);
  for (const name of ['delete_elements', 'move_elements', 'reorder_elements', 'duplicate_elements', 'route_arrows', 'check_layout', 'extract_diagram', 'diff_diagram', 'update_diagram']) assert.ok(offered.includes(name), name);
  assert.ok(!offered.includes('move_elements_to_frame'), 'it could pull in elements from other frames');
  const results = mock.seen.at(-1).body.messages.filter(m => m.role === 'tool').map(m => m.content);
  for (const i of [0, 1, 2, 3, 5]) assert.match(results[i], /not on this frame/, `call ${i}`);
  assert.match(results[4], /needs the ids/);
  assert.match(results[6], /not available/);
  const els = await live();
  assert.equal(els.find(e => e.id === 'in-b').x, 1300, 'the other frame is untouched');
  assert.equal(els.find(e => e.id === 'in-a').x, 30, 'a valid move inside the frame went through');
  const copy = els.find(e => e.id !== 'in-a' && e.type === 'rectangle' && e.y === 200);
  assert.equal(copy?.frameId, 'fa', 'a copy stays on the frame');
  assert.ok(!results[9].includes('in-b'), 'the check sees only this frame');
});

await check('in a frame, a shape joined by an arrow from another frame cannot be moved or deleted, a labelled shape can, and bad id lists are refused', async () => {
  const f = (id, name, x) => ({ id, type: 'frame', name, x, y: 0, width: 800, height: 500 });
  const r = (id, x, frameId) => ({ id, type: 'rectangle', x, y: 100, width: 50, height: 50, frameId });
  await reset([f('fa', 'Alpha', 0), f('fb', 'Beta', 1200), r('s1', 20, 'fa'), r('s2', 120, 'fa'), r('other', 1300, 'fb'),
    { id: 'cross', type: 'arrow', x: 70, y: 125, width: 1230, height: 0, points: [[0, 0], [1230, 0]], start: { id: 's1' }, end: { id: 'other' }, frameId: 'fb' },
    { id: 'lab', type: 'rectangle', x: 300, y: 100, width: 150, height: 60, frameId: 'fa', boundElements: [{ id: 'lab-t', type: 'text' }] },
    { id: 'lab-t', type: 'text', x: 310, y: 110, width: 60, height: 25, text: 'Hi', originalText: 'Hi', containerId: 'lab' }]);
  const calls = [
    { name: 'move_elements', input: { ids: ['s1'], dx: 5, dy: 0 } },
    { name: 'delete_elements', input: { ids: ['s1'] } },
    { name: 'move_elements', input: { ids: ['lab'], dx: 0, dy: 40 } },
    { name: 'delete_elements', input: { ids: 's2' } },
    { name: 'delete_element', input: { id: 's1' } }
  ];
  const mock = await mockModel('openai', n => n <= calls.length ? { tool: calls[n - 1] } : { text: 'ok' });
  const out = await cli(['ai', 'ask', '--frame', 'Alpha', 'go'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 0, out.stderr);
  const results = mock.seen.at(-1).body.messages.filter(m => m.role === 'tool').map(m => m.content);
  assert.match(results[0], /Arrow cross on another frame/);
  assert.match(results[1], /Arrow cross on another frame/);
  assert.match(results[4], /Arrow cross on another frame/, 'the single delete is held to the same rule');
  assert.ok(!/Error|not on this frame/.test(results[2]), results[2]);
  assert.ok(results[3].length > 0 && !(await live()).every(e => e.id !== 's2') , 'a string for ids deletes nothing');
  const els = await live();
  assert.equal(els.find(e => e.id === 's1').x, 20, 'the joined shape did not move');
  assert.equal(els.find(e => e.id === 'lab').y, 140, 'the labelled shape moved');
  assert.equal(els.find(e => e.id === 'lab-t').y, 150, 'with its label');
});

await check('layout_diagram is offered, and in a frame it draws on that frame whatever frame the model names', async () => {
  const f = (id, name, x) => ({ id, type: 'frame', name, x, y: 0, width: 800, height: 500 });
  await reset([f('fa', 'Alpha', 0), f('fb', 'Beta', 1200)]);
  const calls = [{ name: 'layout_diagram', input: { frame: 'Beta', idPrefix: 'd-', nodes: [{ id: 'one', label: 'One' }, { id: 'two', label: 'Two' }], edges: [{ from: 'one', to: 'two' }] } }];
  const mock = await mockModel('openai', n => n <= calls.length ? { tool: calls[n - 1] } : { text: 'ok' });
  const out = await cli(['ai', 'ask', '--frame', 'Alpha', 'go'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 0, out.stderr);
  assert.ok(mock.seen[0].body.tools.some(t => t.function.name === 'layout_diagram'));
  const els = await live();
  assert.equal(els.find(e => e.id === 'd-one').frameId, 'fa');
  assert.ok(!els.some(e => e.frameId === 'fb'), 'nothing on the other frame');
});

await check('outside a frame the model can use the same tools on the whole canvas', async () => {
  await reset([{ id: 'x1', type: 'rectangle', x: 0, y: 0, width: 50, height: 50 }, { id: 'x2', type: 'rectangle', x: 100, y: 0, width: 50, height: 50 }]);
  const calls = [{ name: 'delete_elements', input: { ids: ['x1'] } }, { name: 'check_layout', input: {} }];
  const mock = await mockModel('openai', n => n <= calls.length ? { tool: calls[n - 1] } : { text: 'ok' });
  const out = await cli(['ai', 'ask', 'go'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 0, out.stderr);
  assert.ok((await live()).every(e => e.id !== 'x1'));
  assert.ok(mock.seen[0].body.tools.some(t => t.function.name === 'move_elements_to_frame'));
});

await check('a create that reuses an existing id is refused, so it cannot overwrite that element', async () => {
  await reset([{ id: 'keep', type: 'rectangle', x: 5, y: 5, width: 50, height: 50 }]);
  const call = { name: 'batch_create_elements', input: { elements: [{ id: 'keep', type: 'rectangle', x: 900, y: 900, width: 10, height: 10 }] } };
  const mock = await mockModel('openai', n => n === 1 ? { tool: call } : { text: 'ok' });
  const out = await cli(['ai', 'ask', 'go'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 0, out.stderr);
  assert.match(mock.seen.at(-1).body.messages.filter(m => m.role === 'tool')[0].content, /already exists/);
  assert.equal((await live()).find(e => e.id === 'keep').x, 5);
  const twice = { name: 'batch_create_elements', input: { elements: ['a', 'a'].map(id => ({ id, type: 'rectangle', x: 0, y: 0, width: 10, height: 10 })) } };
  const second = await mockModel('openai', n => n === 1 ? { tool: twice } : { text: 'ok' });
  await cli(['ai', 'ask', 'go'], openaiEnv(second.url));
  second.close();
  assert.match(second.seen.at(-1).body.messages.filter(m => m.role === 'tool')[0].content, /already exists/);
});

await check('--canvas makes the model draw on that canvas and nowhere else', async () => {
  await reset();
  await fetch(`${base}/api/canvases`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'other' }) });
  const mock = await mockModel('openai', n => n === 1 ? { tool: { name: 'batch_create_elements', input: { elements: [box] } } } : { text: 'ok' });
  const out = await cli(['ai', 'ask', '--canvas', 'other', 'draw a box'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 0, out.stderr);
  assert.deepEqual((await (await fetch(`${base}/c/other/api/elements`)).json()).elements.map(e => e.id), ['ai1']);
  assert.deepEqual((await live()).map(e => e.id), [], 'main is untouched');
  await fetch(`${base}/api/canvases/other`, { method: 'DELETE' });
});

await check('a shape cannot be turned into a frame, and comments outside the frame cannot be touched', async () => {
  const f = (id, name, x) => ({ id, type: 'frame', name, x, y: 0, width: 800, height: 500 });
  await reset([f('fa', 'Alpha', 0), f('fb', 'Beta', 1200), { id: 'in-a', type: 'rectangle', x: 20, y: 100, width: 50, height: 50, frameId: 'fa' }]);
  const comment = async (text, x) => (await (await fetch(`${base}/api/comments`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, x, y: 100 }) })).json()).comment.id;
  const mine = await comment('in alpha', 100);
  const theirs = await comment('in beta', 1300);
  const calls = [
    { name: 'update_element', input: { id: 'in-a', type: 'frame' } },
    { name: 'reply_to_comment', input: { id: theirs, text: 'hi' } },
    { name: 'resolve_comments', input: { ids: [mine, theirs] } },
    { name: 'reopen_comment', input: { id: theirs } },
    { name: 'reply_to_comment', input: { id: mine, text: 'on it' } }
  ];
  const mock = await mockModel('openai', n => n <= calls.length ? { tool: calls[n - 1] } : { text: 'ok' });
  const out = await cli(['ai', 'ask', '--frame', 'Alpha', 'go'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 0, out.stderr);
  const results = mock.seen.at(-1).body.messages.filter(m => m.role === 'tool').map(m => m.content);
  assert.match(results[0], /cannot be turned into a frame/);
  for (const i of [1, 2, 3]) assert.match(results[i], /is not in the frame "Alpha"/);
  assert.doesNotMatch(results[4], /not in the frame/, 'a comment inside the frame is allowed');
  assert.equal((await live()).find(e => e.id === 'in-a').type, 'rectangle');
  const all = (await (await fetch(`${base}/api/comments`)).json()).comments;
  assert.equal(all.find(c => c.id === theirs).status, 'open');
  assert.equal(all.find(c => c.id === theirs).messages.length, 1, 'no reply was added outside the frame');
});

await check('a reply blocked by the provider\'s content filter is reported', async () => {
  const mock = await mockModel('openai', () => ({ chunks: [{ choices: [{ delta: {}, finish_reason: 'content_filter' }] }] }));
  const out = await cli(['ai', 'ask', 'x'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 1);
  assert.match(out.stderr, /content filter/);
});

await check('the output budget defaults to 8192 and can be changed', async () => {
  const mock = await mockModel('openai', () => ({ text: 'ok' }));
  await cli(['ai', 'ask', 'x'], openaiEnv(mock.url));
  await cli(['ai', 'ask', 'x'], openaiEnv(mock.url, { AI_MAX_OUTPUT_TOKENS: '16000' }));
  mock.close();
  assert.deepEqual(mock.seen.map(r => r.body.max_tokens), [8192, 16000]);
});

await check('AI_REQUEST_EXTRA adds provider fields but can never replace the ones the runner sets', async () => {
  const mock = await mockModel('openai', () => ({ text: 'ok' }));
  const out = await cli(['ai', 'ask', 'x'], openaiEnv(mock.url, { AI_REQUEST_EXTRA: '{"thinking":{"type":"disabled"},"model":"evil","stream":false}' }));
  mock.close();
  assert.equal(out.code, 0, out.stderr);
  assert.deepEqual(mock.seen[0].body.thinking, { type: 'disabled' });
  assert.deepEqual([mock.seen[0].body.model, mock.seen[0].body.stream], ['test-model', true]);
  for (const bad of ['not json', '[1]', '"x"']) {
    const refused = await cli(['ai', 'ask', 'x'], openaiEnv('http://127.0.0.1:1', { AI_REQUEST_EXTRA: bad }));
    assert.match(refused.stderr, /AI_REQUEST_EXTRA must be a JSON object/);
  }
});

await check('running out of output tokens says how many went on reasoning and what to change', async () => {
  const mock = await mockModel('openai', () => ({ chunks: [
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'batch_create_elements', arguments: '{"el' } }] } }] },
    { choices: [{ delta: {}, finish_reason: 'length' }] },
    { choices: [], usage: { completion_tokens: 4096, completion_tokens_details: { reasoning_tokens: 3684 } } }
  ] }));
  const out = await cli(['ai', 'ask', 'big'], openaiEnv(mock.url));
  mock.close();
  assert.equal(out.code, 1);
  assert.match(out.stderr, /4096 used, 3684 of them on reasoning/);
  assert.match(out.stderr, /Raise AI_MAX_OUTPUT_TOKENS/);
});

await check('Anthropic reports output tokens as usage before the stop', async () => {
  const { anthropic } = await import('../dist/ai/providers/anthropic.js');
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":123}}\n\n', { status: 200 });
  const seen = [];
  try { for await (const e of anthropic('http://x').stream({ model: 'm', system: 's', messages: [], tools: [], maxTokens: 5, apiKey: 'k' })) seen.push(e); }
  finally { globalThis.fetch = realFetch; }
  assert.deepEqual(seen, [{ type: 'usage', outputTokens: 123 }, { type: 'stop', reason: 'max_tokens' }]);
});

await check('an empty AI_BASE_URL for Anthropic uses the default host, as compose passes it', async () => {
  const { loadAiConfig } = await import('../dist/ai/config.js');
  const realFetch = globalThis.fetch;
  let url;
  globalThis.fetch = async u => { url = String(u); return new Response('data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', { status: 200 }); };
  try {
    const { provider } = loadAiConfig({ AI_PROVIDER: 'anthropic', AI_MODEL: 'm', AI_BASE_URL: '', AI_API_KEY: 'k', AI_REQUEST_EXTRA: '' });
    for await (const _ of provider.stream({ model: 'm', system: 's', messages: [], tools: [], maxTokens: 5, apiKey: 'k' })) { /* drain */ }
  } finally { globalThis.fetch = realFetch; }
  assert.equal(url, 'https://api.anthropic.com/v1/messages');
});

canvas.kill('SIGTERM');
if (failures.length) { process.stdout.write(`\n${failures.length} failed\n`); process.exit(1); }
process.stdout.write('\nall ai checks passed\n');
