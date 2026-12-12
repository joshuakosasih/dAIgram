#!/usr/bin/env node
// The server reports its version, and a CLI that finds a server of another version says so, and what to do about it.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { versionMismatch, packageVersion } from '../dist/core/version.js';
import { freePort } from './lib/free-port.mjs';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

await check('equal versions say nothing; an older, a missing and a newer server each say what to do', () => {
  assert.equal(versionMismatch('0.4.0', '0.4.0'), null);
  assert.match(versionMismatch('0.4.0', '0.3.0'), /older than this CLI \(0\.4\.0\).*daigram stop.*daigram start/);
  assert.match(versionMismatch('0.4.0', '0.3.9'), /older/);
  assert.match(versionMismatch('0.4.0', undefined), /does not report its version.*daigram start/);
  assert.match(versionMismatch('0.4.0', '0.4.1'), /newer than this CLI.*update the CLI/);
  assert.match(versionMismatch('0.4.0', '0.10.0'), /newer/, 'versions are compared by number, not as text');
  assert.match(versionMismatch('0.4.0', '0.4.0-beta.1'), /older than this CLI/, 'a pre-release is older than its release');
  assert.match(versionMismatch('0.4.0-beta.1', '0.4.0'), /newer than this CLI/);
  assert.match(versionMismatch('0.4.0-beta.2', '0.4.0-beta.10'), /newer than this CLI/, 'beta.10 is after beta.2');
  assert.equal(versionMismatch('0.4.0', '0.4.0+abc'), null, 'build metadata is not a difference');
  assert.equal(versionMismatch('0.4.0-beta', '0.4.0-beta+abc'), null);
  assert.match(versionMismatch('0.4.0-beta.10', '0.4.0-beta.2'), /older than this CLI/);
  assert.match(versionMismatch('0.4.0', '0.3.0'), /only in memory/);
  assert.match(versionMismatch('0.4.0', '0.3.0', true), /saved to disk/);
});

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// Not spawnSync: the stand-in server below runs in this process and has to answer meanwhile.
const cli = (url, ...args) => new Promise(resolve => {
  const child = spawn('node', [join(root, 'dist', 'bin.js'), ...args], { env: { ...process.env, EXPRESS_SERVER_URL: url, DAIGRAM_NO_AUTOSTART: '1' } });
  let [stdout, stderr] = ['', ''];
  child.stdout.on('data', d => { stdout += d; });
  child.stderr.on('data', d => { stderr += d; });
  child.on('close', status => resolve({ status, stdout, stderr }));
});

const port = await freePort();
const url = `http://127.0.0.1:${port}`;
const server = spawn('node', [join(root, 'dist', 'server.js')], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', EXPRESS_SERVER_URL: url, LOG_LEVEL: 'error' }, stdio: 'ignore' });
for (let i = 0; i < 100; i++) { try { if ((await fetch(`${url}/health`)).ok) break; } catch { /* starting */ } await new Promise(r => setTimeout(r, 100)); }

// A stand-in for a server left running across an upgrade.
const old = await freePort();
const stale = createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ status: 'healthy', service: 'daigram-canvas', pid: 1, elements_count: 0, websocket_clients: 0, ...(req.url === '/health' ? { version: '0.3.0' } : {}) }));
}).listen(old, '127.0.0.1');

try {
  await check('the server reports its version, and status shows both with no warning when they match', async () => {
    assert.equal((await (await fetch(`${url}/health`)).json()).version, packageVersion());
    const run = await cli(url, 'status');
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout);
    assert.deepEqual([out.version.cli, out.version.server, out.version.match], [packageVersion(), packageVersion(), true]);
    assert.equal(out.version.note, undefined);
    assert.doesNotMatch(run.stderr, /warning/);
  });

  await check('status against an older server says so on stderr and in the result', async () => {
    const run = await cli(`http://127.0.0.1:${old}`, 'status');
    const out = JSON.parse(run.stdout);
    assert.equal(out.version.match, false);
    assert.equal(out.version.server, '0.3.0');
    assert.match(out.version.note, /older than this CLI/);
    assert.match(run.stderr, /warning: .*daigram stop/);
  });

  await check('any command that reaches an older server warns once on stderr, and still runs', async () => {
    const run = await cli(`http://127.0.0.1:${old}`, 'describe');
    assert.match(run.stderr, /warning: .*older than this CLI/);
    assert.equal(run.stderr.match(/warning:/g).length, 1);
  });
} finally {
  server.kill('SIGTERM');
  stale.close();
}
process.exit(failed ? 1 : 0);
