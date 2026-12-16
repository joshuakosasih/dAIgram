import type { ReactNode } from 'react'

// The chat's replies are Markdown. Only what a reply needs is drawn, as React elements, so nothing the model writes is ever
// taken as HTML: headings, paragraphs, lists, tables, code, quotes, rules, and bold, italic, code and links inside a line.
const INLINE = /(\*\*(?:[^*]|\*(?!\*))+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\)|(?<![*\w])\*[^*\s](?:[^*]*[^*\s])?\*(?![*\w]))/g

function inline(text: string, key: string): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    const id = `${key}-${i}`
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <strong key={id}>{inline(part.slice(2, -2), id)}</strong>
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return <code key={id}>{part.slice(1, -1)}</code>
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part)
    if (link) {
      // Only web links are followed: a javascript: address is shown as the text it was written as.
      return /^https?:\/\//i.test(link[2]!) ? <a key={id} href={link[2]} target="_blank" rel="noopener noreferrer">{link[1]}</a> : part
    }
    if (part.length > 2 && part.startsWith('*') && part.endsWith('*')) return <em key={id}>{inline(part.slice(1, -1), id)}</em>
    return part
  })
}

const cells = (line: string): string[] => line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map(cell => cell.trim().replace(/\\\|/g, '|'))
const isRule = (line: string): boolean => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line) && line.includes('-')
const isTableStart = (lines: string[], i: number): boolean => lines[i]!.includes('|') && i + 1 < lines.length && isRule(lines[i + 1]!) && lines[i + 1]!.includes('|')
const BLOCK_START = /^(#{1,6}\s|```|\s*[-*+]\s|\s*\d+[.)]\s|>\s?|\s*([-*_])(\s*\2){2,}\s*$)/

export function Markdown({ text }: { text: string }): JSX.Element {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: ReactNode[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    const key = `b${out.length}`
    if (line.trim() === '') { i += 1; continue }
    if (line.startsWith('```')) {
      const code: string[] = []
      for (i += 1; i < lines.length && !lines[i]!.startsWith('```'); i += 1) code.push(lines[i]!)
      i += 1
      out.push(<pre key={key}><code>{code.join('\n')}</code></pre>)
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) { out.push(<p key={key} className={`md-h md-h${Math.min(heading[1]!.length, 4)}`}>{inline(heading[2]!, key)}</p>); i += 1; continue }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(<hr key={key} />); i += 1; continue }
    if (isTableStart(lines, i)) {
      const head = cells(line)
      const body: string[][] = []
      for (i += 2; i < lines.length && lines[i]!.includes('|') && lines[i]!.trim() !== ''; i += 1) body.push(cells(lines[i]!))
      out.push(
        <div key={key} className="md-table"><table>
          <thead><tr>{head.map((cell, c) => <th key={c}>{inline(cell, `${key}h${c}`)}</th>)}</tr></thead>
          <tbody>{body.map((row, r) => <tr key={r}>{head.map((_, c) => <td key={c}>{inline(row[c] ?? '', `${key}r${r}c${c}`)}</td>)}</tr>)}</tbody>
        </table></div>
      )
      continue
    }
    const listed = /^\s*([-*+]|\d+[.)])\s+/.exec(line)
    if (listed) {
      const ordered = /\d/.test(listed[1]!)
      const items: string[] = []
      for (; i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i]!); i += 1) items.push(lines[i]!.replace(/^\s*([-*+]|\d+[.)])\s+/, ''))
      const entries = items.map((item, n) => <li key={n}>{inline(item, `${key}l${n}`)}</li>)
      out.push(ordered ? <ol key={key}>{entries}</ol> : <ul key={key}>{entries}</ul>)
      continue
    }
    if (line.startsWith('>')) {
      const quoted: string[] = []
      for (; i < lines.length && lines[i]!.startsWith('>'); i += 1) quoted.push(lines[i]!.replace(/^>\s?/, ''))
      out.push(<blockquote key={key}>{inline(quoted.join(' '), key)}</blockquote>)
      continue
    }
    const paragraph: string[] = []
    for (; i < lines.length && lines[i]!.trim() !== '' && (paragraph.length === 0 || (!BLOCK_START.test(lines[i]!) && !isTableStart(lines, i))); i += 1) paragraph.push(lines[i]!)
    out.push(<p key={key}>{paragraph.flatMap((l, n) => (n === 0 ? [inline(l, `${key}p${n}`)] : [<br key={`br${n}`} />, inline(l, `${key}p${n}`)]))}</p>)
  }
  return <>{out}</>
}
