import type { ParsedFlowchart } from './mermaid-flowchart.js';

// The part of a Mermaid sequence diagram that says who sends what to whom: participants (with their display names) and
// messages in order, with dashed arrows for replies. Activations, notes, loops and the like are reported and skipped.

const br = (text: string): string => text.replace(/<br\s*\/?>/gi, '\n');
const FRONT_MATTER = /^\s*---[\s\S]*?\n---\s*\n/;
/** Whether the text is a sequence diagram (not a flowchart), after any front matter and comments. */
export const isSequence = (source: string): boolean => /^\s*(?:%%.*\n\s*)*sequenceDiagram\b/.test(source.replace(FRONT_MATTER, ''));

const PARTICIPANT = /^(?:participant|actor)\s+([^\s]+?)(?:\s+as\s+(.+))?$/i;
const MESSAGE = /^(?<from>[^\s-]+?)\s*(?<arrow>--?>>|--?>|--?x|--?\))\s*[+-]?(?<to>[^\s:]+?)\s*(?::\s*(?<text>.*))?$/;

export function parseSequence(source: string): ParsedFlowchart {
  const nodes = new Map<string, { id: string; label?: string; kind: string }>();
  const edges: NonNullable<ParsedFlowchart['edges']> = [];
  const warnings: string[] = [];
  const declare = (id: string, label?: string): void => {
    const known = nodes.get(id);
    if (!known) nodes.set(id, { id, ...(label ? { label: br(label) } : {}), kind: 'participant' });
    else if (label) known.label = br(label);
  };
  for (const raw of source.replace(FRONT_MATTER, '').split(/\r?\n|;/)) {
    const line = raw.replace(/%%.*$/, '').trim();
    if (!line || /^sequenceDiagram\b/i.test(line) || /^autonumber\b/i.test(line)) continue;
    const declared = PARTICIPANT.exec(line);
    if (declared) { declare(declared[1]!, declared[2]?.trim()); continue; }
    const message = MESSAGE.exec(line);
    if (!message) { warnings.push(`Skipped "${line.slice(0, 60)}": only participants and messages are read`); continue; }
    const { from, arrow, to, text } = message.groups as { from: string; arrow: string; to: string; text?: string };
    declare(from);
    declare(to);
    if (from === to) { warnings.push(`Skipped "${line.slice(0, 60)}": a message to itself is not drawn`); continue; }
    const label = text && br(text.trim());
    edges.push({ from, to, ...(label ? { label } : {}), ...(arrow.startsWith('--') ? { style: 'dashed' } : {}) });
  }
  return { nodes: [...nodes.values()], edges, warnings, looseStyle: true };
}
