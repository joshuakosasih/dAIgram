import { parseArgs, CliUsageError } from '../args.js';
import { printJson, readJsonInput } from '../util.js';
import { ensureCanvasRunning } from '../../core/spawn.js';
import { drawDiagram } from '../../core/diagram-ops.js';

// Draws a diagram from a description of its nodes and edges; the same as the layout_diagram tool.
export async function layout(argv: string[]): Promise<void> {
  const { positionals, flags } = parseArgs(argv, { frame: { takesValue: true }, x: { takesValue: true }, y: { takesValue: true } });
  const spec = await readJsonInput(positionals[0], 'diagram');
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new CliUsageError('A diagram is a JSON object with "nodes" (and optionally "edges", "groups", "direction")');
  const number = (name: string): number | undefined => (flags[name] === undefined ? undefined : Number(flags[name]));
  await ensureCanvasRunning();
  printJson(await drawDiagram({ ...spec, ...(flags.frame ? { frame: flags.frame } : {}), ...(number('x') === undefined ? {} : { x: number('x') }), ...(number('y') === undefined ? {} : { y: number('y') }) }));
}
