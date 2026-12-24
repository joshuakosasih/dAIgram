#!/usr/bin/env node
// Runs every scripts/check-*.mjs, several at a time, and prints each one's output in one piece.
// check-render-parity.mjs is manual: it needs network access to esm.sh.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';

const queue = readdirSync('scripts').filter(name => /^check-.*\.mjs$/.test(name) && name !== 'check-render-parity.mjs');
const failed = [];

const run = name => new Promise(resolve => {
  const started = Date.now();
  const output = [];
  const child = spawn(process.execPath, [`scripts/${name}`]);
  child.stdout.on('data', chunk => output.push(chunk));
  child.stderr.on('data', chunk => output.push(chunk));
  child.on('close', code => {
    console.log(`::group::${name} (${Math.round((Date.now() - started) / 1000)}s)\n${Buffer.concat(output)}::endgroup::`);
    if (code !== 0) failed.push(name);
    resolve();
  });
});

await Promise.all(Array.from({ length: availableParallelism() }, async () => {
  while (queue.length) await run(queue.shift());
}));

for (const name of failed) console.log(`::error::${name} failed`);
process.exitCode = failed.length ? 1 : 0;
