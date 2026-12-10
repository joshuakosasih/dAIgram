export const br = (text: string): string => text.replace(/<br\s*\/?>/gi, '\n');
export const FRONT_MATTER = /^\s*---[\s\S]*?\n---\s*\n/;

/** Whether the Mermaid text is this kind of diagram, after any front matter and comments. */
export const isDiagram = (source: string, keyword: string): boolean => new RegExp(`^\\s*(?:%%.*\\n\\s*)*${keyword}\\b`).test(source.replace(FRONT_MATTER, ''));
