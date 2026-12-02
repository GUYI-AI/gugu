/** Auto-added recipients must not turn a leading Markdown block into inline text. */
export function prependMentions(mentions: readonly string[], content: string): string {
  if (!mentions.length) return content
  const source = content.replace(/^(?:[ \t]*\r?\n)*/, '')
  const [first = '', second = ''] = source.split(/\r?\n/, 2)
  const block = /^(?: {4}|\t| {0,3}(?:`{3,}|~{3,}|#{1,6}(?:\s|$)|>|(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)|\|))/.test(first)
    || /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(first)
    || /^ {0,3}(?:=+|-+)\s*$/.test(second)
    || (first.includes('|') && /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/.test(second))
  return `${mentions.join(' ')}${block ? '\n\n' : ' '}${content}`
}
