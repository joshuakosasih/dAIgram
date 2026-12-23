#!/usr/bin/env node
// Feedback is prepared for sending, never sent: a copy on this machine, a GitHub issue link, versions and platform added.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort } from './lib/free-port.mjs';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

// The saved copy goes under the home directory: a scratch one, not the user's.
const home = mkdtempSync(join(tmpdir(), 'daigram-feedback-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.EXPRESS_SERVER_URL = 'http://127.0.0.1:1';
const { prepareFeedback } = await import('../dist/core/feedback.js');
const { packageVersion } = await import('../dist/core/version.js');

await check('the text, the versions and the platform make the report; a copy is saved, and a GitHub issue link carries both', async () => {
  const result = await prepareFeedback('## What did not\nMoving a diagram left its arrows behind.', 'Moving a diagram');
  assert.equal(result.title, 'Moving a diagram');
  assert.match(result.body, /Moving a diagram left its arrows behind/);
  assert.match(result.body, new RegExp(`daigram CLI: ${packageVersion().replace(/\./g, '\\.')}`));
  assert.match(result.body, /platform: \w+ \w+, Node v/);
  assert.match(result.body, /server: not running here/);
  assert.ok(existsSync(result.savedTo) && result.savedTo.startsWith(home));
  assert.match(readFileSync(result.savedTo, 'utf8'), /^# Moving a diagram\n/);
  const url = new URL(result.issueUrl);
  assert.equal(url.origin + url.pathname, 'https://github.com/joshuakosasih/dAIgram/issues/new');
  assert.equal(url.searchParams.get('title'), 'Moving a diagram');
  assert.equal(url.searchParams.get('body'), result.body);
  assert.equal(result.truncated, false);
});

await check('the title defaults to the first line, and diagnostics can be left out', async () => {
  const result = await prepareFeedback('# Arrows stop short\n\nof diamonds', undefined, { diagnose: false });
  assert.equal(result.title, 'Arrows stop short');
  assert.doesNotMatch(result.body, /Diagnostics/);
});

await check('a long report is cut in the link only, with the whole of it in the saved copy', async () => {
  const text = `## Long\n${'a detailed line of feedback '.repeat(400)}`;
  const result = await prepareFeedback(text, 'Long');
  assert.equal(result.truncated, true);
  assert.ok(result.issueUrl.length < 8000, `link is ${result.issueUrl.length} characters`);
  assert.match(new URL(result.issueUrl).searchParams.get('body'), /the whole report is in .*\.md/);
  assert.equal(readFileSync(result.savedTo, 'utf8').includes(text.trim()), true);
});

await check('a long report of characters that take nine in a link is cut until the whole link fits, and without the user\'s home path', async () => {
  const result = await prepareFeedback('中'.repeat(3000), 'T', { diagnose: false });
  assert.equal(result.truncated, true);
  assert.ok(result.issueUrl.length <= 7100, `link is ${result.issueUrl.length} characters`);
  const shown = new URL(result.issueUrl).searchParams.get('body');
  assert.match(shown, /the whole report is in ~\/\.daigram\/feedback\/.*\.md/);
  assert.ok(!decodeURIComponent(result.issueUrl).includes(home), 'the home directory is not in the link');
});

await check('an emoji at a cut, or half of one, does not break the report; two reports in one millisecond keep both copies', async () => {
  const cut = await prepareFeedback(`${'x'.repeat(79)}😀 and more`);
  assert.equal(cut.title.length <= 81, true);
  assert.doesNotThrow(() => new URL(cut.issueUrl));
  const lone = await prepareFeedback(`broken \ud83d half`, undefined, { diagnose: false });
  assert.match(lone.body, /broken \ufffd half/);
  const RealDate = Date;
  globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [0])); } };
  try {
    const [a, b] = await Promise.all([prepareFeedback('one', 'A'), prepareFeedback('two', 'B')]);
    assert.notEqual(a.savedTo, b.savedTo);
    assert.match(readFileSync(a.savedTo, 'utf8'), /one/);
    assert.match(readFileSync(b.savedTo, 'utf8'), /two/);
  } finally {
    globalThis.Date = RealDate;
  }
});

await check('a very long explicit title is cut, so the link still fits', async () => {
  const result = await prepareFeedback('hi', 'a'.repeat(10000), { diagnose: false });
  assert.equal(result.title.length, 120);
  assert.ok(result.issueUrl.length <= 7100);
});

await check('the CLI command reads a report from stdin and prints the same, and says nothing was sent', async () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const out = await new Promise((resolve, reject) => {
    const child = spawn('node', [join(root, 'dist', 'bin.js'), 'feedback', '-', '--title', 'From the CLI'], { env: { ...process.env, DAIGRAM_NO_AUTOSTART: '1' } });
    let stdout = '';
    child.stdout.on('data', d => { stdout += d; });
    child.on('close', code => (code === 0 ? resolve(stdout) : reject(new Error(`exit ${code}`))));
    child.stdin.end('It worked well.');
  });
  const result = JSON.parse(out);
  assert.equal(result.title, 'From the CLI');
  assert.match(result.issueUrl, /^https:\/\/github\.com\/.*\/issues\/new\?/);
  assert.match(result.next, /Nothing has been sent/);
});

await check('the canvas server writes up the page\'s feedback itself: its health and the browser, not a server found over HTTP', async () => {
  const port = await freePort();
  const server = spawn(process.execPath, ['dist/server.js'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', LOG_LEVEL: 'error' }, stdio: 'ignore' });
  const exited = new Promise(resolve => server.on('exit', resolve));
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    const post = (body, headers = {}) => fetch(`${base}/api/feedback`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'TestBrowser/1', ...headers }, body: JSON.stringify(body) });
    const result = await (await post({ text: 'The grid is off', title: 'Grid' })).json();
    assert.equal(result.success, true);
    assert.equal(result.sendUrl, undefined);
    assert.match(result.body, new RegExp(`daigram server: ${packageVersion().replace(/\./g, '\\.')}`));
    assert.match(result.body, /browser: TestBrowser\/1/);
    assert.match(result.issueUrl, /\/issues\/new\?title=Grid&body=/);
    assert.doesNotMatch((await (await post({ text: 'x', diagnostics: false })).json()).body, /Diagnostics/);
    assert.equal((await post({ text: '  ' })).status, 400);
    assert.equal((await post({ text: 'x'.repeat(60001) })).status, 413);
    const copies = () => readdirSync(join(home, '.daigram', 'feedback')).length;
    const before = copies();
    const long = await (await post({ text: 'a detailed line of feedback '.repeat(400) })).json();
    assert.equal(copies(), before, 'the server keeps no copy');
    assert.equal(long.savedTo, undefined);
    assert.equal(long.truncated, true);
    const shown = new URL(long.issueUrl).searchParams.get('body');
    assert.match(shown, /copy the whole report from the Feedback dialog/);
    assert.ok(!shown.includes('.daigram') && !JSON.stringify(long).includes(home), 'no path of the server');
    assert.equal((await post({ text: 'x' }, { origin: 'https://elsewhere.example' })).status, 403);
  } finally {
    server.kill('SIGTERM');
    await exited;
  }
});

await check('the page is told where to send a report only when the server was given an address', async () => {
  const port = await freePort();
  const server = spawn(process.execPath, ['dist/server.js'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', LOG_LEVEL: 'error', DAIGRAM_FEEDBACK_URL: '/reports' }, stdio: 'ignore' });
  const exited = new Promise(resolve => server.on('exit', resolve));
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    const result = await (await fetch(`${base}/api/feedback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'x' }) })).json();
    assert.equal(result.sendUrl, '/reports');
  } finally {
    server.kill('SIGTERM');
    await exited;
  }
});

process.exit(failed ? 1 : 0);
