import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import { parseArgs, CliUsageError } from '../args.js';
import { printJson, note } from '../util.js';

const SKILL_NAME = 'daigram-skill';

// The published package layout is <root>/{dist,skills,...}; this module
// compiles to dist/cli/commands/, so the package root is three levels up.
// Resolving relative to the module path keeps this working from the npx
// cache and global installs alike.
function findSkillSource(): string {
  const packageRoot = fileURLToPath(new URL('../../..', import.meta.url));
  const source = path.join(packageRoot, 'skills', SKILL_NAME);
  if (!fs.existsSync(path.join(source, 'SKILL.md'))) {
    throw new Error(`Bundled skill not found at ${source} (broken install?)`);
  }
  return source;
}

function expandHome(input: string): string {
  if (input === '~') return os.homedir();
  if (input.startsWith(`~${path.sep}`)) return path.join(os.homedir(), input.slice(2));
  return input;
}

// Where each agent keeps its skills.
const AGENT_ROOTS: Record<string, string[]> = { claude: ['.claude', 'skills'], codex: ['.codex', 'skills'] };

/** `all`, an agent name, several agent names with commas, or a skills folder. */
function resolveTargets(spec: string): Array<{ root: string; mode: string }> {
  if (!spec.trim()) throw new CliUsageError('--target needs all, an agent (claude, codex), several separated by commas, or a skills folder');
  const names = spec === 'all' ? Object.keys(AGENT_ROOTS) : spec.split(',');
  const unknown = names.filter(name => !Object.hasOwn(AGENT_ROOTS, name));
  if (!unknown.length) {
    return [...new Set(names)].map(name => ({ root: path.join(os.homedir(), ...AGENT_ROOTS[name]!), mode: `target:${name}` }));
  }
  if (spec.includes(',')) throw new CliUsageError(`--target: unknown agent "${unknown[0]}" (use claude, codex or all)`);
  return [{ root: path.resolve(expandHome(spec)), mode: `target:${spec}` }];
}

function countFiles(dir: string): number {
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) count += countFiles(path.join(dir, entry.name));
    else count++;
  }
  return count;
}

export async function installSkill(argv: string[]): Promise<void> {
  const { flags } = parseArgs(argv, {
    dir: { takesValue: true },
    target: { takesValue: true },
    'print-source': { takesValue: false }
  });
  const source = findSkillSource();

  if (flags['print-source'] === true) {
    printJson({
      success: true,
      skill: SKILL_NAME,
      source,
      files: countFiles(source)
    });
    return;
  }

  if (flags.dir !== undefined && flags.target !== undefined) {
    throw new CliUsageError('Use either --dir <skills-root> or --target <alias|skills-root>, not both');
  }

  const places = flags.dir !== undefined
    ? [{ root: path.resolve(expandHome(flags.dir as string)), mode: 'dir' }]
    : resolveTargets((flags.target as string | undefined) ?? 'all');

  // Every target is checked before any is written, so a refusal leaves all of them as they were.
  const plan = places.map(({ root, mode }) => {
    const target = path.join(root, SKILL_NAME);
    let lstat: fs.Stats | undefined;
    try {
      lstat = fs.lstatSync(target);
    } catch { /* target does not exist yet */ }
    if (lstat?.isSymbolicLink()) {
      throw new Error(`${target} is a symlink; refusing to replace it. Remove it manually if you want the CLI to manage this install.`);
    }
    return { root, mode, target, existed: !!lstat };
  });

  // Replace, never overlay: stale files from older skill versions must not survive an upgrade.
  // Stage into a sibling temp dir, then swap.
  const installs: Array<{ mode: string; root: string; target: string; files: number }> = [];
  for (const { root, mode, target, existed } of plan) {
    let staging: string | undefined;
    try {
      fs.mkdirSync(root, { recursive: true });
      staging = fs.mkdtempSync(path.join(root, `.${SKILL_NAME}-staging-`));
      fs.cpSync(source, staging, { recursive: true });
      if (existed) {
        fs.rmSync(target, { recursive: true, force: true });
        note(`Replaced existing install at ${target}`);
      }
      fs.renameSync(staging, target);
    } catch (error) {
      if (staging) fs.rmSync(staging, { recursive: true, force: true });
      throw new Error(`${(error as Error).message} (stopped at ${target}; already installed: ${installs.map(i => i.target).join(', ') || 'none'})`);
    }
    installs.push({ mode, root, target, files: countFiles(target) });
  }

  printJson({ success: true, skill: SKILL_NAME, installs });
}
