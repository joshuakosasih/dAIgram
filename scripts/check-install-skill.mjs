#!/usr/bin/env node
// install-skill: the bundled skill goes under its own name, and that name is the one in its front matter.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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
const run = (...args) => {
  const result = spawnSync('node', [join(root, 'dist', 'bin.js'), 'install-skill', ...args], { encoding: 'utf8' });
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

process.exit(failed ? 1 : 0);
