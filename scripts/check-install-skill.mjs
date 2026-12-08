#!/usr/bin/env node
// install-skill: the bundled skill goes under its own name, and that name is the one in its front matter.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.stack?.split('\n').slice(0, 4).join('\n     ')}`);
  }
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// HOME is a throwaway folder, so nothing is written to the real agent folders.
const attempt = (home, ...args) => spawnSync('node', [join(root, 'dist', 'bin.js'), 'install-skill', ...args], { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } });
const run = (...args) => {
  const result = attempt(mkdtempSync(join(tmpdir(), 'home-')), ...args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};

await check('the skill is installed as daigram-skill, and its front matter names itself the same', () => {
  const dir = mkdtempSync(join(tmpdir(), 'skills-'));
  run('--dir', dir);
  const installed = join(dir, 'daigram-skill', 'SKILL.md');
  assert.ok(existsSync(installed));
  assert.equal(/^name:\s*(\S+)/m.exec(readFileSync(installed, 'utf8'))[1], 'daigram-skill');
  assert.ok(!existsSync(join(dir, 'excalidraw-skill')), 'the upstream name is left alone');
});

await check('installing again replaces the skill without leaving old files behind', () => {
  const dir = mkdtempSync(join(tmpdir(), 'skills-'));
  run('--dir', dir);
  writeFileSync(join(dir, 'daigram-skill', 'stale.md'), 'old');
  run('--dir', dir);
  assert.ok(existsSync(join(dir, 'daigram-skill', 'SKILL.md')));
  assert.ok(!existsSync(join(dir, 'daigram-skill', 'stale.md')));
});

await check('--print-source names the skill and where it is bundled', () => {
  const out = run('--print-source');
  assert.equal(out.skill, 'daigram-skill');
  assert.ok(existsSync(join(out.source, 'SKILL.md')));
});

await check('with no target it installs for Claude Code and Codex, and a target can name one, several, or a folder', () => {
  const home = mkdtempSync(join(tmpdir(), 'home-'));
  const both = JSON.parse(attempt(home).stdout);
  assert.deepEqual(both.installs.map(i => i.mode), ['target:claude', 'target:codex']);
  for (const agent of ['.claude', '.codex']) assert.ok(existsSync(join(home, agent, 'skills', 'daigram-skill', 'SKILL.md')), agent);

  const onlyCodex = mkdtempSync(join(tmpdir(), 'home-'));
  attempt(onlyCodex, '--target', 'codex');
  assert.ok(existsSync(join(onlyCodex, '.codex', 'skills', 'daigram-skill')));
  assert.ok(!existsSync(join(onlyCodex, '.claude')));

  const listed = JSON.parse(attempt(mkdtempSync(join(tmpdir(), 'home-')), '--target', 'claude,codex').stdout);
  assert.equal(listed.installs.length, 2);
  const folder = mkdtempSync(join(tmpdir(), 'skills-'));
  attempt(home, '--target', folder);
  assert.ok(existsSync(join(folder, 'daigram-skill', 'SKILL.md')));
});

await check('a target that is not an agent name, an empty target and a stray comma are refused or taken as a folder, never half-understood', () => {
  const home = mkdtempSync(join(tmpdir(), 'home-'));
  for (const bad of ['', 'claude,', 'claude,nope', 'constructor,codex']) {
    const result = attempt(home, '--target', bad);
    assert.notEqual(result.status, 0, `"${bad}" is refused`);
    assert.match(result.stderr, /--target/);
  }
  for (const name of ['constructor', '__proto__']) assert.equal(attempt(home, '--target', join(tmpdir(), `folder-${name}`)).status, 0);
  assert.ok(!existsSync(join(home, '.claude')), 'nothing was written for an agent');
});

await check('a target that is a symlink is refused before any target is written', () => {
  const home = mkdtempSync(join(tmpdir(), 'home-'));
  mkdirSync(join(home, '.codex', 'skills'), { recursive: true });
  symlinkSync(tmpdir(), join(home, '.codex', 'skills', 'daigram-skill'));
  const result = attempt(home);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /symlink/);
  assert.ok(!existsSync(join(home, '.claude')), 'nothing was written for Claude Code either');
});

process.exit(failed ? 1 : 0);
