import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, CliUsageError } from '../args.js';
import { printJson, readJsonInput } from '../util.js';
import { mergeSchema, readSchema, schemaDiagram, type SqlFile } from '../../core/sql-schema.js';
import type { DiagramSpec } from '../../core/diagram-layout.js';

const filesOf = (paths: string[]): SqlFile[] => paths.flatMap((path) => {
  const found = statSync(path).isDirectory() ? readdirSync(path).filter((f) => f.endsWith('.sql')).sort().map((f) => join(path, f)) : [path];
  return found.map((file) => ({ name: file.split('/').pop() ?? file, sql: readFileSync(file, 'utf8') }));
});

// The ER diagram that SQL migrations leave behind, as a diagram spec for layout; with --into, merged into a spec that exists, and what changed.
export async function schema(argv: string[]): Promise<void> {
  const { positionals, flags } = parseArgs(argv, { into: { takesValue: true }, group: { takesValue: true } });
  if (positionals.length === 0) throw new CliUsageError('Usage: schema <migration.sql | folder> [...] [--into diagram.json --group "<group of the tables>"]');
  const read = readSchema(filesOf(positionals));
  const derived = schemaDiagram(read);
  if (flags.into === undefined) { printJson({ ...derived, ...(read.warnings.length ? { warnings: read.warnings } : {}) }); return; }
  if (!flags.group) throw new CliUsageError('--into needs --group: the group of the diagram whose tables come from the schema');
  const existing = await readJsonInput(String(flags.into), 'diagram') as DiagramSpec;
  printJson({ ...mergeSchema(existing, derived, String(flags.group)), ...(read.warnings.length ? { warnings: read.warnings } : {}) });
}
