import type { Cardinality, DiagramEdge, DiagramNode, DiagramSpec } from './diagram-layout.js';

// Reads SQL migrations (CREATE TABLE, ALTER TABLE, DROP TABLE and unique indexes, in file order) into the tables they leave behind,
// and draws those as an ER diagram. Nothing runs and nothing is guessed: what a statement does not say is not in the diagram.

export interface SqlFile { name: string; sql: string }
export interface Column { name: string; type: string; notNull: boolean }
interface ForeignKey { name?: string; columns: string[]; table: string; target: string[] }
export interface Table {
  name: string;
  columns: Column[];
  primaryKey: string[];
  uniques: string[][];
  foreignKeys: ForeignKey[];
  /** The migration files that create or change the table, in order. */
  sources: string[];
}
export interface Schema { tables: Table[]; warnings: string[] }

const TYPES: Record<string, string> = {
  'timestamp with time zone': 'timestamptz', 'timestamp without time zone': 'timestamp', 'time with time zone': 'timetz', 'character varying': 'varchar',
  'double precision': 'float8', int: 'integer', int4: 'integer', int8: 'bigint', int2: 'smallint', bool: 'boolean', character: 'char'
};
const CONSTRAINT_WORDS = new Set(['not', 'null', 'default', 'primary', 'unique', 'references', 'check', 'constraint', 'generated', 'collate']);

/** Comments out, then the statements: split on semicolons that are not inside quotes, parentheses or a $$ body. */
function statementsOf(sql: string): string[] {
  const text = sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
  const out: string[] = [];
  let depth = 0, quote = '', dollar = '', start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (dollar) { if (text.startsWith(dollar, i)) { i += dollar.length - 1; dollar = ''; } continue; }
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === "'" || c === '"') quote = c;
    else if (c === '$') { const tag = /^\$[A-Za-z_]*\$/.exec(text.slice(i))?.[0]; if (tag) { dollar = tag; i += tag.length - 1; } }
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ';' && depth === 0) { out.push(text.slice(start, i).trim()); start = i + 1; }
  }
  out.push(text.slice(start).trim());
  return out.filter(Boolean);
}

/** `a, b (c, d), e` as ['a', 'b (c, d)', 'e']. */
function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0, quote = '', start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === "'" || c === '"') quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) { parts.push(text.slice(start, i).trim()); start = i + 1; }
  }
  parts.push(text.slice(start).trim());
  return parts.filter(Boolean);
}

const unquote = (name: string): string => name.replace(/^"(.*)"$/, '$1').replace(/^public\./i, '').toLowerCase();
const names = (list: string): string[] => splitTop(list).map(unquote);
const NAME = '("[^"]+"|[A-Za-z_][\\w$.]*)';
const bodyOf = (text: string): string => text.slice(text.indexOf('(') + 1, text.lastIndexOf(')'));

function normalType(raw: string): string {
  const lower = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  const [, base = lower, args = ''] = /^([a-z ]+?)\s*(\(.*\))?$/.exec(lower) ?? [];
  const array = /\[\]$/.test(lower) ? '[]' : '';
  return `${TYPES[base.replace(/\[\]$/, '').trim()] ?? base.replace(/\[\]$/, '').trim()}${args.replace(/\s+/g, '')}${array}`;
}

interface ColumnDef { column: Column; primary: boolean; unique: boolean; references?: { table: string; target: string[] } }

function columnOf(def: string): ColumnDef | undefined {
  const head = new RegExp(`^${NAME}\\s+(.*)$`, 's').exec(def.trim());
  if (!head) return undefined;
  const rest = head[2]!;
  const words = rest.split(/\s+/);
  let cut = words.findIndex((w) => CONSTRAINT_WORDS.has(w.toLowerCase().replace(/\(.*$/, '')));
  if (cut < 0) cut = words.length;
  const type = normalType(words.slice(0, cut).join(' '));
  const tail = words.slice(cut).join(' ');
  const ref = new RegExp(`\\breferences\\s+${NAME}\\s*(?:\\(([^)]*)\\))?`, 'i').exec(tail);
  const primary = /\bprimary\s+key\b/i.test(tail);
  return {
    column: { name: unquote(head[1]!), type, notNull: primary || /\bnot\s+null\b/i.test(tail) },
    primary,
    unique: /\bunique\b/i.test(tail),
    ...(ref ? { references: { table: unquote(ref[1]!), target: ref[2] ? names(ref[2]) : [] } } : {})
  };
}

function constraintOf(text: string): { primary?: string[]; unique?: string[]; foreign?: ForeignKey } | undefined {
  const bare = text.replace(new RegExp(`^constraint\\s+${NAME}\\s+`, 'i'), '');
  const name = new RegExp(`^constraint\\s+${NAME}\\s`, 'i').exec(text)?.[1];
  let m = /^primary\s+key\s*\(([^)]*)\)/i.exec(bare);
  if (m) return { primary: names(m[1]!) };
  m = /^unique\s*\(([^)]*)\)/i.exec(bare);
  if (m) return { unique: names(m[1]!) };
  m = new RegExp(`^foreign\\s+key\\s*\\(([^)]*)\\)\\s*references\\s+${NAME}\\s*(?:\\(([^)]*)\\))?`, 'i').exec(bare);
  if (m) return { foreign: { ...(name ? { name: unquote(name) } : {}), columns: names(m[1]!), table: unquote(m[2]!), target: m[3] ? names(m[3]) : [] } };
  return undefined;
}

export function readSchema(files: readonly SqlFile[]): Schema {
  const tables = new Map<string, Table>();
  const warnings: string[] = [];
  const touch = (table: Table, file: string): void => { if (!table.sources.includes(file)) table.sources.push(file); };
  const find = (name: string, file: string, statement: string): Table | undefined => {
    const table = tables.get(unquote(name));
    if (!table) warnings.push(`${file}: "${statement.slice(0, 60)}" changes a table that is not created in these files: ${unquote(name)}`);
    return table;
  };

  const addColumn = (table: Table, def: ColumnDef): void => {
    table.columns = table.columns.filter((c) => c.name !== def.column.name).concat(def.column);
    if (def.primary) table.primaryKey = [def.column.name];
    if (def.unique) table.uniques.push([def.column.name]);
    if (def.references) table.foreignKeys.push({ columns: [def.column.name], table: def.references.table, target: def.references.target });
  };

  for (const file of files) {
    for (const statement of statementsOf(file.sql)) {
      const create = new RegExp(`^create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?${NAME}\\s*\\(`, 'i').exec(statement);
      if (create) {
        const table: Table = { name: unquote(create[1]!), columns: [], primaryKey: [], uniques: [], foreignKeys: [], sources: [file.name] };
        for (const part of splitTop(bodyOf(statement))) {
          const rule = constraintOf(part);
          if (rule?.primary) table.primaryKey = rule.primary;
          else if (rule?.unique) table.uniques.push(rule.unique);
          else if (rule?.foreign) table.foreignKeys.push(rule.foreign);
          else if (/^(constraint|check|exclude|like)\b/i.test(part)) continue;
          else { const def = columnOf(part); if (def) addColumn(table, def); else warnings.push(`${file.name}: a column of ${table.name} was not understood: "${part.slice(0, 60)}"`); }
        }
        if (!tables.has(table.name)) tables.set(table.name, table);
        continue;
      }

      const drop = new RegExp(`^drop\\s+table\\s+(?:if\\s+exists\\s+)?(.*?)(?:\\s+(?:cascade|restrict))?$`, 'is').exec(statement);
      if (drop) { for (const name of splitTop(drop[1]!)) tables.delete(unquote(name)); continue; }

      const alter = new RegExp(`^alter\\s+table\\s+(?:only\\s+)?(?:if\\s+exists\\s+)?${NAME}\\s+(.*)$`, 'is').exec(statement);
      if (alter) {
        const table = find(alter[1]!, file.name, statement);
        if (!table) continue;
        touch(table, file.name);
        for (const action of splitTop(alter[2]!)) {
          let m: RegExpExecArray | null;
          if ((m = new RegExp(`^add\\s+(?:column\\s+)?(?:if\\s+not\\s+exists\\s+)?(.*)$`, 'is').exec(action)) && !/^(constraint|primary|unique|foreign|check)\b/i.test(m[1]!)) {
            const def = columnOf(m[1]!); if (def) addColumn(table, def); else warnings.push(`${file.name}: a column added to ${table.name} was not understood: "${m[1]!.slice(0, 60)}"`);
          } else if ((m = /^add\s+(.*)$/is.exec(action))) {
            const rule = constraintOf(m[1]!);
            if (rule?.primary) table.primaryKey = rule.primary; else if (rule?.unique) table.uniques.push(rule.unique); else if (rule?.foreign) table.foreignKeys.push(rule.foreign);
          } else if ((m = new RegExp(`^drop\\s+column\\s+(?:if\\s+exists\\s+)?${NAME}`, 'i').exec(action))) {
            const gone = unquote(m[1]!);
            table.columns = table.columns.filter((c) => c.name !== gone);
            table.primaryKey = table.primaryKey.filter((c) => c !== gone);
            table.uniques = table.uniques.filter((u) => !u.includes(gone));
            table.foreignKeys = table.foreignKeys.filter((f) => !f.columns.includes(gone));
          } else if ((m = new RegExp(`^drop\\s+constraint\\s+(?:if\\s+exists\\s+)?${NAME}`, 'i').exec(action))) {
            table.foreignKeys = table.foreignKeys.filter((f) => f.name !== unquote(m![1]!));
          } else if ((m = new RegExp(`^rename\\s+column\\s+${NAME}\\s+to\\s+${NAME}`, 'i').exec(action))) {
            const [from, to] = [unquote(m[1]!), unquote(m[2]!)];
            const swap = (c: string): string => (c === from ? to : c);
            table.columns = table.columns.map((c) => (c.name === from ? { ...c, name: to } : c));
            table.primaryKey = table.primaryKey.map(swap);
            table.uniques = table.uniques.map((u) => u.map(swap));
            table.foreignKeys = table.foreignKeys.map((f) => ({ ...f, columns: f.columns.map(swap) }));
            for (const other of tables.values()) other.foreignKeys = other.foreignKeys.map((f) => (f.table === table.name ? { ...f, target: f.target.map(swap) } : f));
          } else if ((m = new RegExp(`^rename\\s+to\\s+${NAME}`, 'i').exec(action))) {
            const to = unquote(m[1]!);
            for (const other of tables.values()) other.foreignKeys = other.foreignKeys.map((f) => (f.table === table.name ? { ...f, table: to } : f));
            // The table keeps its place in the order.
            const entries = [...tables.entries()].map(([key, value]): [string, Table] => (value === table ? [to, table] : [key, value]));
            table.name = to;
            tables.clear();
            for (const [key, value] of entries) tables.set(key, value);
          } else if ((m = new RegExp(`^alter\\s+(?:column\\s+)?${NAME}\\s+(?:set\\s+data\\s+)?type\\s+(.*?)(?:\\s+using\\s+.*)?$`, 'is').exec(action))) {
            const [col, type] = [unquote(m[1]!), normalType(m[2]!)];
            table.columns = table.columns.map((c) => (c.name === col ? { ...c, type } : c));
          } else if ((m = new RegExp(`^alter\\s+(?:column\\s+)?${NAME}\\s+(set|drop)\\s+not\\s+null`, 'i').exec(action))) {
            const [col, notNull] = [unquote(m[1]!), m[2]!.toLowerCase() === 'set'];
            table.columns = table.columns.map((c) => (c.name === col ? { ...c, notNull } : c));
          }
        }
        continue;
      }

      const index = new RegExp(`^create\\s+unique\\s+index\\s+(?:concurrently\\s+)?(?:if\\s+not\\s+exists\\s+)?(?:${NAME}\\s+)?on\\s+(?:only\\s+)?${NAME}\\s*(?:using\\s+\\w+\\s*)?\\(([^)]*)\\)\\s*(where\\b.*)?$`, 'is').exec(statement);
      if (index && !index[4]) {
        const table = tables.get(unquote(index[2]!));
        const columns = names(index[3]!);
        if (table && columns.every((c) => table.columns.some((x) => x.name === c))) { table.uniques.push(columns); touch(table, file.name); }
      }
    }
  }
  return { tables: [...tables.values()], warnings };
}

const keyed = (table: Table, column: string): string | undefined =>
  table.primaryKey.includes(column) ? 'PK' : table.foreignKeys.some((f) => f.columns.includes(column)) ? 'FK' : table.uniques.some((u) => u.length === 1 && u[0] === column) ? 'UQ' : undefined;

/** One table node per table (a row per column: its type, and PK, FK or UQ), and one edge per foreign key, with its cardinality. */
export function schemaDiagram(schema: Schema): { nodes: DiagramNode[]; edges: DiagramEdge[] } {
  const known = new Map(schema.tables.map((t) => [t.name, t]));
  const nodes = schema.tables.map((table): DiagramNode => ({
    id: table.name, label: table.name, kind: 'table',
    rows: table.columns.map((c) => ({ name: c.name, value: c.type, ...(keyed(table, c.name) ? { marker: keyed(table, c.name)! } : {}) }))
  }));
  const edges: DiagramEdge[] = [];
  for (const table of schema.tables) {
    for (const fk of table.foreignKeys) {
      const target = known.get(fk.table);
      if (!target || fk.columns.length !== 1) continue;
      const [column] = fk.columns as [string];
      const optional = !table.columns.find((c) => c.name === column)?.notNull;
      const alone = (table.primaryKey.length === 1 && table.primaryKey[0] === column) || table.uniques.some((u) => u.length === 1 && u[0] === column);
      const to: Cardinality = optional ? 'zero-or-one' : 'one';
      edges.push({
        from: table.name, to: fk.table, fromColumn: column, toColumn: fk.target[0] ?? target.primaryKey[0] ?? 'id',
        ...(optional ? { style: 'dashed' as const } : {}),
        cardinality: { from: alone ? 'zero-or-one' : 'zero-or-many', to }
      });
    }
  }
  return { nodes, edges };
}

export interface Merged { spec: DiagramSpec; changes: string[] }

const sameRows = (a: DiagramNode, b: DiagramNode): boolean => JSON.stringify(a.rows ?? []) === JSON.stringify(b.rows ?? []);
const edgeKey = (e: DiagramEdge): string => `${e.from}.${e.fromColumn ?? ''}>${e.to}.${e.toColumn ?? ''}`;

/**
 * Brings the tables of an existing diagram spec up to date with the schema: the tables of the group named `group` are the ones the schema
 * owns. A table the schema has is updated (what a person set on it, its colour and label, stays), one it lacks is dropped, a new one is
 * added to the group. Everything outside the group, and every edge that leaves it, is left as it was. `changes` says what moved.
 */
export function mergeSchema(existing: DiagramSpec, derived: { nodes: DiagramNode[]; edges: DiagramEdge[] }, group: string): Merged {
  const groups = existing.groups ?? [];
  const owned = groups.find((g) => g.label === group);
  if (!owned) throw new Error(`The diagram has no group "${group}": it is the group of the tables that come from the schema`);
  const was = new Set(owned.nodes);
  const changes: string[] = [];
  const byId = new Map(derived.nodes.map((n) => [n.id, n]));
  const nodes: DiagramNode[] = [];
  for (const node of existing.nodes) {
    if (!was.has(node.id)) { nodes.push(node); continue; }
    const next = byId.get(node.id);
    if (!next) { changes.push(`Removed the table ${node.id}`); continue; }
    if (!sameRows(node, next)) {
      const [before, after] = [new Map((node.rows ?? []).map((r) => [r.name, r])), new Map((next.rows ?? []).map((r) => [r.name, r]))];
      for (const [name, row] of after) {
        const old = before.get(name);
        if (!old) changes.push(`Added the column ${node.id}.${name}`);
        else if (old.value !== row.value || old.marker !== row.marker) changes.push(`Changed the column ${node.id}.${name}`);
      }
      for (const name of before.keys()) if (!after.has(name)) changes.push(`Removed the column ${node.id}.${name}`);
    }
    nodes.push({ ...node, rows: next.rows });
  }
  const added = derived.nodes.filter((n) => !existing.nodes.some((e) => e.id === n.id));
  for (const node of added) { nodes.push(node); changes.push(`Added the table ${node.id}`); }

  const members = new Set([...owned.nodes.filter((id) => byId.has(id)), ...added.map((n) => n.id)]);
  const derivedEdges = new Map(derived.edges.map((e) => [edgeKey(e), e]));
  const edges: DiagramEdge[] = [];
  const seen = new Set<string>();
  for (const old of existing.edges ?? []) {
    if (!(was.has(old.from) && was.has(old.to))) { edges.push(old); continue; }
    const next = derivedEdges.get(edgeKey(old));
    if (!next) { changes.push(`Removed the relationship ${edgeKey(old)}`); continue; }
    seen.add(edgeKey(old));
    // What the schema says (the ends, the cardinality, dashed or not) replaces what was there; a label a person gave stays.
    const { label } = old;
    edges.push({ ...next, ...(label ? { label } : {}) });
    if (JSON.stringify(old.cardinality) !== JSON.stringify(next.cardinality) || old.style !== next.style) changes.push(`Changed the relationship ${edgeKey(old)}`);
  }
  for (const [key, next] of derivedEdges) if (!seen.has(key)) { edges.push(next); changes.push(`Added the relationship ${key}`); }

  return {
    spec: { ...existing, nodes, edges, groups: groups.map((g) => (g === owned ? { ...g, nodes: [...members] } : g)) },
    changes
  };
}
