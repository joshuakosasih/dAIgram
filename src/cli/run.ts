import { CliUsageError } from './args.js';
import { packageVersion } from '../core/version.js';
import * as server from './commands/server.js';
import * as elements from './commands/elements.js';
import * as scene from './commands/scene.js';
import { snapshot } from './commands/snapshot.js';
import { compare } from './commands/compare.js';
import { canvases } from './commands/canvases.js';
import { comment } from './commands/comment.js';
import { frame } from './commands/frame.js';
import { ai } from './commands/ai.js';
import { arrange } from './commands/arrange.js';
import { check } from './commands/check.js';
import { evidence } from './commands/evidence.js';
import { diff, extract, layout, updateDiagramCommand } from './commands/layout.js';
import { installSkill } from './commands/install-skill.js';
import { feedback } from './commands/feedback.js';
import { render } from './commands/render.js';
import { edit } from './commands/edit.js';
import { IMAGE_FLAG_USAGE } from './image-options.js';

interface Command {
  handler: (argv: string[]) => Promise<void>;
  summary: string;
  usage: string;
}

const COMMANDS: Record<string, Command> = {
  start: { handler: server.start, summary: 'Start the canvas server (detached)', usage: 'start' },
  stop: { handler: server.stop, summary: 'Stop the canvas server', usage: 'stop' },
  status: { handler: server.status, summary: 'Canvas health, element count, renderers, browser clients', usage: 'status' },
  apply: { handler: elements.apply, summary: 'Apply a {create,update,delete} patch in one call', usage: 'apply [patch.json|-] [--frame <name|id>] (update entries accept direct fields or {id,set:{...}})' },
  add: { handler: elements.add, summary: 'Create elements from a JSON array', usage: 'add [elements.json] [--frame <name|id>] (or stdin) | add --one \'{"type":"rectangle",...}\'' },
  update: { handler: elements.update, summary: 'Update one element', usage: 'update <id> [--frame <name|id>] --set \'{"backgroundColor":"#ffc9c9"}\'' },
  delete: { handler: elements.del, summary: 'Delete elements by id', usage: 'delete <id> [<id> ...]' },
  get: { handler: elements.get, summary: 'Get one element by id', usage: 'get <id> [--frame <name|id>]' },
  selection: { handler: elements.selection, summary: 'Get currently selected element IDs on canvas', usage: 'selection' },
  query: { handler: elements.query, summary: 'Query elements (server + typed client-side filters)', usage: 'query [--frame <name|id>] [--type rectangle] [--bbox x0,y0,x1,y1] [--filter locked=true] [--filter-json \'{...}\'] [--limit N] [--offset N] [--fields id,type,x,y] (with a limit, offset or fields the result is {total, offset, count, elements})' },
  describe: { handler: scene.describe, summary: 'AI-readable scene description (plain text)', usage: 'describe [--frame <name|id>]' },
  screenshot: { handler: scene.screenshot, summary: 'Render the canvas to PNG/SVG (headless; no browser tab needed)', usage: `screenshot [--out file.png|file.svg] [--renderer auto|node|browser] [--frame <name|id>] ${IMAGE_FLAG_USAGE}` },
  render: { handler: render, summary: 'Render JSON, Obsidian .excalidraw.md, or embedded-scene PNG to PNG/SVG offline (no canvas server)', usage: `render [scene.excalidraw|note.excalidraw.md|scene.excalidraw.png|-] [--out file.png|file.svg] [--frame <id>] ${IMAGE_FLAG_USAGE} (PNG input must contain an embedded scene; or stdin)` },
  edit: { handler: edit, summary: 'Edit a PNG that carries its scene, in the browser, saving back into the same file', usage: 'edit <file.excalidraw.png> [--no-open]  (runs until Ctrl+C; the file as it was is kept in ~/.daigram/backups)' },
  export: { handler: scene.exportCmd, summary: 'Export the scene as .excalidraw JSON or Obsidian .excalidraw.md', usage: 'export [--out scene.excalidraw | note.excalidraw.md] [--format json|obsidian] (a .md out path implies obsidian)' },
  import: { handler: scene.importCmd, summary: 'Import JSON, Obsidian .excalidraw.md, or embedded-scene PNG (merge by default)', usage: 'import [scene.excalidraw|note.excalidraw.md|scene.excalidraw.png|-] [--replace] (PNG input must contain an embedded scene; or stdin)' },
  mermaid: { handler: scene.mermaid, summary: 'Convert a Mermaid diagram and add it to the canvas (no browser tab needed)', usage: 'mermaid [diagram.mmd|-] (or stdin)' },
  canvases: { handler: canvases, summary: 'List / create / rename / duplicate / delete canvases (work on one with --canvas <id>)', usage: 'canvases list | create <name> | rename <id> <name> | duplicate <id> [name] | delete <id>' },
  snapshot: { handler: snapshot, summary: 'Save / list / restore named canvas snapshots', usage: 'snapshot save|list|restore [name]' },
  frame: { handler: frame, summary: 'List, add, adopt into, reorder and delete frames', usage: 'frame list | add <name> [--width N] [--height N | --around a,b,c [--padding N]] | adopt <name|id> --ids a,b,c | reorder <name|id> <position> | delete <name|id>' },
  comment: { handler: comment, summary: 'List, answer and resolve comments left on the canvas', usage: 'comment list [--open|--resolved] [--frame <name|id>] | add <text> [--element <id>] [--at x,y] | reply <id> <text> | resolve <id> [<id> ...] [--note <text>] | reopen <id> | delete <id>' },
  ai: { handler: ai, summary: 'Ask a model to edit the canvas (needs AI_PROVIDER, AI_MODEL, AI_API_KEY)', usage: 'ai ask <message> [--frame <name|id>]' },
  arrange: { handler: arrange, summary: 'Align, distribute, group, lock, duplicate, move, reorder elements; route arrows at right angles', usage: 'arrange align|distribute|group|ungroup|lock|unlock|duplicate|move|order|route|container --ids a,b,c [--to left|horizontal|back|front|...] [--dx N --dy N] [--frame <name|id>]' },
  layout: { handler: layout, summary: 'Draw a diagram from nodes, edges and groups: placed, sized and joined for you', usage: 'layout [diagram.json|-] [--frame <name|id>] [--x N --y N]  ({nodes:[{id,label,kind?,rows?}],edges:[{from,to,label?,style?}],groups?,direction?: right|down})' },
  'update-diagram': { handler: updateDiagramCommand, summary: 'Change the diagram on the canvas: add, rename, recolour, remove nodes and arrows, set a table\'s columns', usage: 'update-diagram [change.json|-] [--dry-run] [--frame <name|id>]  ({add:{nodes:[{id,label,kind?,group?}],edges:[{from,to,label?,style?}]},change:{nodes:[{node,label?,color?,link?,evidence?,rows?:[{name,value?,marker?}]}],edges:[{from,to,label?,style?}]},remove:{nodes:[...],edges:[{from,to}]}})' },
  extract: { handler: extract, summary: "Read the canvas's diagram (nodes, edges, groups) as JSON or Mermaid", usage: 'extract [--frame <name|id>] [--mermaid]' },
  compare: { handler: compare, summary: 'What changed between two diagrams, as a list and as two marked pictures', usage: 'compare <snapshot|file.excalidraw> [--to <snapshot|file.excalidraw>] [--frame <name|id>] [--out <name> [--focus [--around <n>]]]  (to: the canvas; --out writes <name>-before.png and <name>-after.png; --focus draws only the changes and their neighbours, --around <n> (0 to 10) also the n boxes lying nearest each)' },
  diff: { handler: diff, summary: 'Compare a definition of the diagram with the canvas: missing, extra, changed, reversed', usage: 'diff [definition.json|-] [--frame <name|id>] | diff --mermaid <file.mmd|->' },
  check: { handler: check, summary: 'Report what makes the diagram hard to read: labels that do not fit, overlaps, arrows through shapes, cramped or oversized shapes', usage: 'check [--frame <name|id>]' },
  evidence: { handler: evidence, summary: 'Check the evidence on nodes and arrows against the files it names', usage: 'evidence check [--root <dir>] [--frame <name|id>]  (cited quotes are looked for in the cited lines; exit 1 when one does not hold)' },
  share: { handler: scene.share, summary: 'Export to a shareable excalidraw.com URL', usage: 'share' },
  clear: { handler: scene.clear, summary: 'Clear the whole canvas', usage: 'clear --yes' },
  feedback: { handler: feedback, summary: 'Prepare feedback to send: your text plus versions and platform, saved here, with a GitHub issue link', usage: 'feedback [report.md|-] [--title <text>] [--no-diagnostics]' },
  'install-skill': { handler: installSkill, summary: 'Install the bundled agent skill', usage: 'install-skill [--dir <skills-root>] [--target all|claude|codex|<skills-root>] [--print-source]  (default: all = Claude Code and Codex; prefix a folder named like an agent with ./)' }
};

function printHelp(): void {
  const lines = [
    `daigram ${packageVersion()} — whiteboard for humans and AI agents`,
    '',
    'Usage:',
    '  daigram                  Run the MCP stdio server (for MCP clients)',
    '  daigram <command> [...]  Drive the canvas from the command line',
    '',
    'Commands:',
    ...Object.entries(COMMANDS).map(([name, cmd]) => `  ${name.padEnd(14)} ${cmd.summary}`),
    '',
    'Conventions:',
    '  Results are JSON on stdout — except `describe` (plain text) and raw-content',
    '  output when --out is omitted (`export` scene JSON, `screenshot --format svg`).',
    '  Diagnostics go to stderr.',
    '  Exit codes: 0 ok, 1 error, 2 usage, 3 canvas unreachable, 4 browser tab required (--renderer browser).',
    '  Canvas-driving commands auto-start the server (disable with DAIGRAM_NO_AUTOSTART=1).',
    '  Canvas URL comes from EXPRESS_SERVER_URL (default http://127.0.0.1:3000) or --url.',
    '  --canvas <id> (or CANVAS_ID) works on another canvas than `main`; see `canvases`.',
    '',
    'Run `daigram help <command>` for per-command usage.'
  ];
  process.stdout.write(lines.join('\n') + '\n');
}

function exitCodeFor(error: unknown): number {
  if (error instanceof CliUsageError) return 2;
  const code = (error as any)?.code;
  if (code === 'CANVAS_UNREACHABLE') return 3;
  if (code === 'BROWSER_REQUIRED') return 4;
  return 1;
}

export async function runCli(argv: string[]): Promise<void> {
  const [name, ...rest] = argv;

  if (!name || name === 'help' || name === '--help' || name === '-h') {
    const topic = name === 'help' ? rest[0] : undefined;
    if (topic && COMMANDS[topic]) {
      process.stdout.write(`Usage: daigram ${COMMANDS[topic].usage}\n  ${COMMANDS[topic].summary}\n`);
    } else {
      printHelp();
    }
    return;
  }

  if (name === '--version' || name === '-v' || name === 'version') {
    process.stdout.write(packageVersion() + '\n');
    return;
  }

  const command = COMMANDS[name];
  if (!command) {
    process.stderr.write(`Unknown command "${name}". Run \`daigram help\` for the list.\n`);
    process.exitCode = 2;
    return;
  }

  try {
    await command.handler(rest);
  } catch (error) {
    if (!(error as any)?.quiet) {
      process.stderr.write(`Error: ${(error as Error).message}\n`);
    }
    if (error instanceof CliUsageError) {
      process.stderr.write(`Usage: daigram ${command.usage}\n`);
    }
    process.exitCode = exitCodeFor(error);
  }
}
