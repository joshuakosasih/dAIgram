import type { Definition } from './diagram-extract.js';

// The part of Mermaid flowcharts that says what is connected to what: nodes with their shapes and labels, edges with
// their labels and dashed lines, and subgraphs. Styling, classes and click handlers are ignored; a line that cannot be
// read is reported and skipped, so the rest is still compared.

export interface ParsedFlowchart extends Definition {
  warnings: string[];
}

// A plain box could be any kind of card or box in the diagram, so only the shapes that mean something are a kind.
const OPENERS: Array<[string, string, string | undefined]> = [
  ['[(', ')]', 'database'],
  ['([', '])', 'terminator'],
  ['((', '))', 'terminator'],
  ['[[', ']]', undefined],
  ['{{', '}}', undefined],
  ['{', '}', 'decision'],
  ['[', ']', undefined],
  ['(', ')', undefined],
  ['>', ']', 'note']
];

const unquote = (text: string): string => {
  const trimmed = text.trim();
  const inner = /^"(.*)"$/s.exec(trimmed)?.[1] ?? trimmed;
  return inner.replace(/<br\s*\/?>/gi, '\n').replace(/#quot;/g, '"');
};

const ARROWS: Array<{ pattern: RegExp; style?: 'dashed'; label: number }> = [
  { pattern: /^\s*<?--\s+(.{1,200}?)\s+-->/, label: 1 },
  { pattern: /^\s*<?--\s+(.{1,200}?)\s+---/, label: 1 },
  { pattern: /^\s*<?-\.\s+(.{1,200}?)\s+\.->/, style: 'dashed', label: 1 },
  { pattern: /^\s*<?==\s+(.{1,200}?)\s+==>/, label: 1 },
  { pattern: /^\s*<?(?:-->|---|==>|===|--[xo])(?:\s*\|("[^"]*"|[^|]*)\|)?/, label: 1 },
  { pattern: /^\s*<?(?:-\.->|-\.-)(?:\s*\|("[^"]*"|[^|]*)\|)?/, style: 'dashed', label: 1 }
];

interface NodeRef { id: string; label?: string; kind?: string }

function readNode(text: string): { node: NodeRef; rest: string } | null {
  const match = /^\s*([A-Za-z0-9_.]+)/.exec(text);
  if (!match) return null;
  const id = match[1]!;
  let rest = text.slice(match[0].length);
  for (const [open, close, kind] of OPENERS) {
    if (!rest.startsWith(open)) continue;
    // The label may be quoted and hold the closing characters, so a quoted label is read up to its closing quote.
    const quoted = rest.slice(open.length).match(/^\s*"((?:[^"\\]|\\.)*)"/);
    const end = quoted ? open.length + quoted[0].length : rest.indexOf(close, open.length);
    if (end < open.length || (quoted && !rest.slice(end).trimStart().startsWith(close))) return null;
    const label = quoted ? quoted[1]! : rest.slice(open.length, end);
    const after = quoted ? rest.slice(end).trimStart() : rest.slice(end);
    return { node: { id, label: unquote(label), kind }, rest: after.slice(close.length).replace(/^:::\w+/, '') };
  }
  rest = rest.replace(/^:::\w+/, '');
  return { node: { id }, rest };
}

// Lines and semicolons end a statement, except inside a quoted label, where "#quot;" and the like are text.
function statements(source: string): string[] {
  const out: string[] = [];
  let current = '';
  let quoted = false;
  for (const char of source) {
    if (char === '"') quoted = !quoted;
    if (!quoted && (char === '\n' || char === ';')) { out.push(current); current = ''; } else if (char !== '\r') current += char;
  }
  return [...out, current];
}

const MAX_LINE = 5000;

export function parseFlowchart(source: string): ParsedFlowchart {
  const nodes = new Map<string, NodeRef>();
  const edges: NonNullable<Definition['edges']> = [];
  const groups: NonNullable<Definition['groups']> = [];
  const warnings: string[] = [];
  const open: Array<{ id?: string; label: string; nodes: string[] }> = [];
  const note = (ref: NodeRef): void => {
    const known = nodes.get(ref.id);
    nodes.set(ref.id, { ...known, ...Object.fromEntries(Object.entries(ref).filter(([, value]) => value !== undefined)) } as NodeRef);
    for (const group of open) if (!group.nodes.includes(ref.id)) group.nodes.push(ref.id);
  };

  for (const raw of statements(source.replace(/%%[^\n]*/g, ''))) {
    const line = raw.trim();
    if (line.length > MAX_LINE) { warnings.push(`A line of ${line.length} characters is too long to read, so it is not compared`); continue; }
    if (!line || /^(flowchart|graph)\b/i.test(line) || /^(style|classDef|class|click|linkStyle|direction)\b/.test(line)) continue;
    const sub = /^subgraph\s+(.+)$/.exec(line);
    if (sub) {
      const titled = /^([A-Za-z0-9_.]+)\s*\[(.*)\]$/s.exec(sub[1]!.trim());
      open.push(titled ? { id: titled[1], label: unquote(titled[2]!), nodes: [] } : { label: unquote(sub[1]!), nodes: [] });
      continue;
    }
    if (line === 'end') { const done = open.pop(); if (done) groups.push(done); continue; }

    // A chain: node, arrow, node, arrow, ... where "A & B" joins several nodes on one side of an arrow.
    let rest = line;
    let previous: string[] | null = null;
    let pendingArrow: { style?: 'dashed'; label?: string } | null = null;
    let ok = true;
    while (rest.trim()) {
      const side: string[] = [];
      for (;;) {
        const read = readNode(rest);
        if (!read) { ok = false; break; }
        note(read.node);
        side.push(read.node.id);
        rest = read.rest;
        const joined = /^\s*&/.exec(rest);
        if (!joined) break;
        rest = rest.slice(joined[0].length);
      }
      if (!ok) break;
      if (previous && pendingArrow) {
        for (const from of previous) for (const to of side) {
          edges.push({ from, to, ...(pendingArrow.label ? { label: pendingArrow.label } : {}), ...(pendingArrow.style ? { style: pendingArrow.style } : {}) });
        }
      }
      previous = side;
      pendingArrow = null;
      if (!rest.trim()) break;
      let found = false;
      for (const arrow of ARROWS) {
        const match = arrow.pattern.exec(rest);
        if (!match) continue;
        const label = match[arrow.label];
        pendingArrow = { ...(label?.trim() ? { label: unquote(label) } : {}), ...(arrow.style ? { style: arrow.style } : {}) };
        rest = rest.slice(match[0].length);
        found = true;
        break;
      }
      if (!found) { ok = false; break; }
    }
    if (!ok || pendingArrow) warnings.push(`Could not read this line, so it is not compared: ${line}`);
  }
  for (const group of open.splice(0)) { warnings.push(`The subgraph "${group.label}" is not closed with end`); groups.push(group); }

  return {
    nodes: [...nodes.values()].map(node => ({ id: node.id, ...(node.label === undefined ? {} : { label: node.label }), ...(node.kind ? { kind: node.kind } : {}) })),
    edges,
    groups: groups.map(group => ({ ...(group.id ? { id: group.id } : {}), label: group.label, nodes: group.nodes })),
    warnings
  };
}
