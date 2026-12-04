#!/usr/bin/env node
// EXCALIDRAW_HEADERS checks — pure Node, loopback only, no external network.
// Run after `npm run build:server`: node scripts/check-extra-headers.mjs

import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const failures = [];
async function check(name, fn) {
  try { await fn(); process.stdout.write(`ok   ${name}\n`); }
  catch (error) { failures.push(name); process.stdout.write(`FAIL ${name}\n     ${error.message}\n`); }
}

const { canvasFetch, parseExtraHeaders, isLoopbackHost, assertExtraHeadersUsable } =
  await import(new URL('../dist/core/request-headers.js', import.meta.url));

const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

const seen = [];
const canvas = http.createServer((req, res) => {
  seen.push({ url: req.url, headers: req.headers });
  res.setHeader('content-type', 'application/json');
  if (req.url === '/health') return res.end(JSON.stringify({ status: 'healthy', service: 'daigram-canvas' }));
  res.end(JSON.stringify({ success: true, elements: [] }));
});
const port = await listen(canvas);

// Redirect pair: A answers 302 -> B (a different origin); B records whatever reaches it.
const reachedB = [];
const serverB = http.createServer((req, res) => { reachedB.push(req.headers); res.end('{}'); });
const portB = await listen(serverB);
const serverA = http.createServer((_req, res) => { res.statusCode = 302; res.setHeader('location', `http://127.0.0.1:${portB}/landing`); res.end(); });
const portA = await listen(serverA);

const SECRET = 'S3CR3T-value';
const HEADERS = JSON.stringify({ Authorization: `Bearer ${SECRET}`, 'X-Extra': 'yes' });
const withEnv = async (env, fn) => {
  const saved = { h: process.env.EXCALIDRAW_HEADERS, i: process.env.EXCALIDRAW_ALLOW_INSECURE_HEADERS };
  for (const k of ['EXCALIDRAW_HEADERS', 'EXCALIDRAW_ALLOW_INSECURE_HEADERS']) delete process.env[k];
  Object.assign(process.env, env);
  try { return await fn(); }
  finally {
    for (const [k, v] of [['EXCALIDRAW_HEADERS', saved.h], ['EXCALIDRAW_ALLOW_INSECURE_HEADERS', saved.i]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
};
const message = (e) => String(e?.message ?? e);

const cli = (url, env = {}) =>
  run(process.execPath, ['dist/bin.js', 'query'], {
    env: { PATH: process.env.PATH, EXCALIDRAW_NO_AUTOSTART: '1', EXPRESS_SERVER_URL: url, ...env },
    timeout: 20000,
  }).then((r) => ({ code: 0, ...r }), (e) => ({ code: e.code ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' }));

await check('CLI: headers are sent on API requests but never on the /health identity probe', async () => {
  seen.length = 0;
  const r = await cli(`http://127.0.0.1:${port}`, { EXCALIDRAW_HEADERS: HEADERS });
  assert.equal(r.code, 0, r.stderr);
  const api = seen.find((s) => s.url.startsWith('/api/'));
  const health = seen.find((s) => s.url === '/health');
  assert.ok(api && health, 'both requests were made');
  assert.equal(api.headers.authorization, `Bearer ${SECRET}`);
  assert.equal(api.headers['x-extra'], 'yes');
  assert.equal(health.headers.authorization, undefined);
  assert.equal(health.headers['x-extra'], undefined);
});

await check('CLI: nothing extra is sent when EXCALIDRAW_HEADERS is unset', async () => {
  seen.length = 0;
  const r = await cli(`http://127.0.0.1:${port}`);
  assert.equal(r.code, 0, r.stderr);
  const api = seen.find((s) => s.url.startsWith('/api/'));
  assert.equal(api.headers.authorization, undefined);
  assert.equal(api.headers['x-extra'], undefined);
});

await check('CLI: invalid configs fail clearly and never echo the secret', async () => {
  for (const bad of ['not json', '[1,2]', '{"X-A":5}', '{"bad name":"v"}', `{"X-A":"a\\nb-${SECRET}"}`, `{"X-A":"ünï-${SECRET}"}`, `{"Host":"${SECRET}"}`]) {
    const r = await cli(`http://127.0.0.1:${port}`, { EXCALIDRAW_HEADERS: bad });
    assert.notEqual(r.code, 0, `should fail for ${bad}`);
    assert.match(r.stderr + r.stdout, /EXCALIDRAW_HEADERS/);
    assert.ok(!(r.stderr + r.stdout).includes(SECRET), `secret echoed for ${bad}`);
  }
});

await check('MCP server: exits immediately on invalid or insecure EXCALIDRAW_HEADERS config', async () => {
  const mcp = (env) => run(process.execPath, ['dist/index.js'], {
    env: { PATH: process.env.PATH, EXCALIDRAW_NO_AUTOSTART: '1', ...env }, timeout: 20000,
  }).then((r) => ({ code: 0, ...r }), (e) => ({ code: e.code ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' }));
  const bad = await mcp({ EXCALIDRAW_HEADERS: `{"X-A":5-${SECRET}`, EXPRESS_SERVER_URL: `http://127.0.0.1:${port}` });
  assert.notEqual(bad.code, 0);
  assert.match(bad.stderr, /EXCALIDRAW_HEADERS/);
  assert.ok(!bad.stderr.includes(SECRET));
  const insecure = await mcp({ EXCALIDRAW_HEADERS: HEADERS, EXPRESS_SERVER_URL: 'http://canvas.invalid:3000' });
  assert.notEqual(insecure.code, 0);
  assert.match(insecure.stderr, /Refusing to send EXCALIDRAW_HEADERS over plain http/);
  assert.ok(!insecure.stderr.includes(SECRET));
});

await check('loopback detection: only real loopback hosts are trusted for plain http', async () => {
  const loopback = ['localhost', 'LOCALHOST', '127.0.0.1', '127.1.2.3', '[::1]', '::1'];
  const notLoopback = ['127.evil.com', '127.0.0.1.evil.com', 'localhost.evil.com', 'localhost.', 'foo.localhost', '0.0.0.0', '[::ffff:7f00:1]', '10.0.0.1', 'example.com', '1270.0.0.1'];
  for (const h of loopback) assert.equal(isLoopbackHost(h), true, h);
  for (const h of notLoopback) assert.equal(isLoopbackHost(h), false, h);
});

await check('plain http to a non-loopback host is refused before any connection; the opt-out allows it', async () => {
  await withEnv({ EXCALIDRAW_HEADERS: HEADERS }, async () => {
    for (const url of ['http://127.evil.com/', 'http://127.0.0.1.evil.com/', 'http://localhost.evil.com/', 'http://0.0.0.0:1/', 'http://127.0.0.1@evil.invalid/']) {
      await assert.rejects(canvasFetch(url), (e) => /Refusing to send EXCALIDRAW_HEADERS over plain http/.test(message(e)) && !message(e).includes(SECRET), url);
    }
  });
  await withEnv({ EXCALIDRAW_HEADERS: HEADERS, EXCALIDRAW_ALLOW_INSECURE_HEADERS: '1' }, async () => {
    assert.doesNotThrow(() => assertExtraHeadersUsable('http://canvas.internal:3000'));
  });
  await withEnv({}, async () => assert.deepEqual(assertExtraHeadersUsable('http://canvas.internal:3000'), {}));
});

await check('redirects are not followed while extra headers are set (no header leak to the redirect target)', async () => {
  reachedB.length = 0;
  await withEnv({ EXCALIDRAW_HEADERS: JSON.stringify({ 'X-Api-Key': SECRET }) }, async () => {
    await assert.rejects(canvasFetch(`http://127.0.0.1:${portA}/api/elements`), (e) => /redirect/.test(message(e)) && !message(e).includes(SECRET));
  });
  assert.equal(reachedB.length, 0, 'the redirect target must never be contacted');
  // sanity: without extra headers behaviour is unchanged and the redirect is followed
  await withEnv({}, async () => { await canvasFetch(`http://127.0.0.1:${portA}/api/elements`); });
  assert.equal(reachedB.length, 1);
  assert.equal(reachedB[0]['x-api-key'], undefined);
});

await check('caller-supplied headers win over EXCALIDRAW_HEADERS (case-insensitive)', async () => {
  seen.length = 0;
  await withEnv({ EXCALIDRAW_HEADERS: JSON.stringify({ 'x-test': 'from-env', 'X-Other': 'env' }) }, async () => {
    await canvasFetch(`http://127.0.0.1:${port}/api/elements`, { headers: { 'X-TEST': 'from-caller' } });
  });
  const hit = seen.find((s) => s.url === '/api/elements');
  assert.equal(hit.headers['x-test'], 'from-caller');
  assert.equal(hit.headers['x-other'], 'env');
});

await check('reserved/hop-by-hop headers and bad values are rejected without echoing them', async () => {
  for (const name of ['Host', 'content-length', 'Transfer-Encoding', 'Connection', 'Upgrade', 'TE', 'Trailer', 'Keep-Alive', 'Proxy-Connection']) {
    assert.throws(() => parseExtraHeaders(JSON.stringify({ [name]: SECRET })), (e) => /managed by the HTTP client/.test(message(e)) && !message(e).includes(SECRET), name);
  }
  for (const value of [`a\u0000b${SECRET}`, `a\u0001${SECRET}`, `a\u007f${SECRET}`, `é${SECRET}`, `a\r\nX: y${SECRET}`]) {
    assert.throws(() => parseExtraHeaders(JSON.stringify({ 'X-A': value })), (e) => /control or non-ASCII/.test(message(e)) && !message(e).includes(SECRET));
  }
  assert.throws(() => parseExtraHeaders(JSON.stringify({ [`bad name ${SECRET}`]: 'v' })), (e) => /invalid name/.test(message(e)) && !message(e).includes(SECRET));
  assert.deepEqual(parseExtraHeaders(JSON.stringify({ 'X-Ok': 'tab\tand space' })), { 'X-Ok': 'tab\tand space' });
  assert.deepEqual(parseExtraHeaders(undefined), {});
  assert.deepEqual(parseExtraHeaders('  '), {});
});

canvas.close(); serverA.close(); serverB.close();
if (failures.length) {
  process.stdout.write(`\n${failures.length} check(s) failed\n`);
  process.exit(1);
}
process.stdout.write('\nall extra-headers checks passed\n');
