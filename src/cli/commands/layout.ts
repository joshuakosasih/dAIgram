import { parseArgs, CliUsageError } from '../args.js';
import { printJson, readJsonInput, readTextInput } from '../util.js';
import { ensureCanvasRunning } from '../../core/spawn.js';
import { diffAgainstCanvas, drawDiagram, extractFromCanvas } from '../../core/diagram-ops.js';
import { updateDiagram } from '../../core/diagram-update-ops.js';

// Draws a diagram from a description of its nodes and edges; the same as the layout_diagram tool.
export async function layout(argv: string[]): Promise<void> {
  const { positionals, flags } = parseArgs(argv, { frame: { takesValue: true }, x: { takesValue: true }, y: { takesValue: true } });
  const spec = await readJsonInput(positionals[0], 'diagram');
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new CliUsageError('A diagram is a JSON object with "nodes" (and optionally "edges", "groups", "direction")');
  const number = (name: string): number | undefined => (flags[name] === undefined ? undefined : Number(flags[name]));
  await ensureCanvasRunning();
  printJson(await drawDiagram({ ...spec, ...(flags.frame ? { frame: flags.frame } : {}), ...(number('x') === undefined ? {} : { x: number('x') }), ...(number('y') === undefined ? {} : { y: number('y') }) }));
}

// The diagram's Intent as JSON (or Mermaid text), read from what is on the canvas; the same as the extract_diagram tool.
export async function extract(argv: string[]): Promise<void> {
  const { flags } = parseArgs(argv, { frame: { takesValue: true }, mermaid: { takesValue: false } });
  await ensureCanvasRunning();
  printJson(await extractFromCanvas({ ...(flags.frame ? { frame: flags.frame } : {}), ...(flags.mermaid ? { format: 'mermaid' } : {}) }));
}

// Compares a definition (JSON with nodes/edges/groups, or Mermaid text with --mermaid) with the canvas; the same as diff_diagram.
export async function diff(argv: string[]): Promise<void> {
  const { positionals, flags } = parseArgs(argv, { frame: { takesValue: true }, mermaid: { takesValue: false } });
  await ensureCanvasRunning();
  const frame = flags.frame ? { frame: flags.frame } : {};
  if (flags.mermaid) {
    printJson(await diffAgainstCanvas({ mermaid: await readTextInput(positionals[0], 'Mermaid text'), ...frame }));
    return;
  }
  const definition = await readJsonInput(positionals[0], 'definition');
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) throw new CliUsageError('A definition is a JSON object with "nodes" (and optionally "edges", "groups")');
  printJson(await diffAgainstCanvas({ ...definition, ...frame }));
}

// Changes the diagram already on the canvas: add, change and remove nodes and arrows, with nothing that is there moving; the same as update_diagram.
export async function updateDiagramCommand(argv: string[]): Promise<void> {
  const { positionals, flags } = parseArgs(argv, { frame: { takesValue: true }, 'dry-run': { takesValue: false } });
  const patch = await readJsonInput(positionals[0], 'change');
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new CliUsageError('A change is a JSON object with "add", "change" and/or "remove"');
  await ensureCanvasRunning();
  printJson(await updateDiagram({ ...patch, ...(flags.frame ? { frame: flags.frame } : {}), ...(flags['dry-run'] ? { dryRun: true } : {}) }));
}
