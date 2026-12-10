import type { Cardinality, DiagramRow } from './diagram-layout.js';
import type { Definition } from './diagram-extract.js';
import { FRONT_MATTER, isDiagram } from './mermaid-common.js';

// The part of a Mermaid ER diagram that says what the entities hold and how they relate: entities with their attributes
// (type, name, keys) and relationships with the cardinality at each end. Comments on attributes are left out.

// The symbols to write for each end of a relationship: the left one beside the first entity, the right one beside the second.
export const LEFT_SYMBOL: Record<Cardinality, string> = { 'one': '||', 'zero-or-one': '|o', 'one-or-many': '}|', 'zero-or-many': '}o' };
export const RIGHT_SYMBOL: Record<Cardinality, string> = { 'one': '||', 'zero-or-one': 'o|', 'one-or-many': '|{', 'zero-or-many': 'o{' };

export const isEr = (source: string): boolean => isDiagram(source, 'erDiagram');

export interface ParsedEr extends Definition {
  nodes: Array<{ id: string; label: string; kind: 'table'; rows: DiagramRow[] }>;
  edges: Array<{ from: string; to: string; label?: string; style?: 'dashed'; cardinality: { from: Cardinality; to: Cardinality } }>;
  warnings: string[];
}

// What the symbol beside an entity says about how many of that entity take part; Mermaid accepts either spelling on either side.
const CARDINALITY: Record<string, Cardinality> = { '||': 'one', '|o': 'zero-or-one', 'o|': 'zero-or-one', '}|': 'one-or-many', '|{': 'one-or-many', '}o': 'zero-or-many', 'o{': 'zero-or-many' };
const SYMBOL = Object.keys(CARDINALITY).map(symbol => symbol.replace(/[|{}]/g, '\\$&')).join('|');

const unquote = (name: string): string => name.replace(/^"(.*)"$/, '$1');

const NAME = '"[^"]+"|[^\\s{\\["]+';
const RELATION = new RegExp(`^(?<a>${NAME})\\s+(?<left>${SYMBOL})(?<line>--|\\.\\.|\\.-|-\\.)(?<right>${SYMBOL})\\s+(?<b>${NAME})(?:\\s*:\\s*(?<label>.*))?$`);
const ENTITY = new RegExp(`^(?:${NAME})$`);
const BLOCK = new RegExp(`^(?<name>${NAME})(?:\\[(?<alias>"[^"]*"|[^\\]]*)\\])?\\s*\\{$`);
const ATTRIBUTE = /^(?<type>\S+)\s+(?<name>\S+?)(?:\s+(?<keys>(?:PK|FK|UK)(?:\s*,\s*(?:PK|FK|UK))*))?(?:\s+"[^"]*")?$/;

export function parseEr(source: string): ParsedEr {
  const nodes = new Map<string, ParsedEr['nodes'][number]>();
  const edges: ParsedEr['edges'] = [];
  const warnings: string[] = [];
  const entity = (name: string, label?: string): ParsedEr['nodes'][number] => {
    const id = unquote(name);
    let node = nodes.get(id);
    if (!node) nodes.set(id, node = { id, label: label || id, kind: 'table', rows: [] });
    else if (label) node.label = label;
    return node;
  };
  let open: ParsedEr['nodes'][number] | undefined;
  for (const raw of source.replace(FRONT_MATTER, '').split(/\r?\n/)) {
    const line = raw.replace(/%%.*$/, '').trim();
    if (!line || /^erDiagram\b/.test(line)) continue;
    if (open) {
      if (line === '}') { open = undefined; continue; }
      const attribute = ATTRIBUTE.exec(line)?.groups;
      if (!attribute) { warnings.push(`Skipped "${line.slice(0, 60)}": an attribute is a type, a name and optional keys`); continue; }
      open.rows.push({ name: attribute.name!, value: attribute.type!, ...(attribute.keys ? { marker: attribute.keys.replace(/\s+/g, '') } : {}) });
      continue;
    }
    const block = BLOCK.exec(line)?.groups;
    if (block) { open = entity(block.name!, block.alias && unquote(block.alias)); continue; }
    const relation = RELATION.exec(line)?.groups;
    if (relation) {
      const [from, to] = [entity(relation.a!), entity(relation.b!)];
      const label = relation.label && unquote(relation.label.trim());
      edges.push({ from: from.id, to: to.id, ...(label ? { label } : {}), ...(relation.line === '--' ? {} : { style: 'dashed' as const }), cardinality: { from: CARDINALITY[relation.left!]!, to: CARDINALITY[relation.right!]! } });
      continue;
    }
    if (ENTITY.test(line)) { entity(line); continue; }
    warnings.push(`Skipped "${line.slice(0, 60)}": only entities, attributes and relationships are read`);
  }
  return { nodes: [...nodes.values()], edges, warnings };
}
