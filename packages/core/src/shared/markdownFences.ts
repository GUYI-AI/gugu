/** Marks fenced code lines, including delimiters, without changing line positions. */
export function fencedLineMask(text: string, onOpen?: (index: number, info: string) => void): boolean[] {
  let fence: { marker: string; length: number } | null = null;
  return text.split('\n').map((line, index) => {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (match && match[1][0] === fence.marker && match[1].length >= fence.length && !match[2].trim()) {
        fence = null;
      }
      return true;
    }
    // Backticks in an info string identify an inline code span, not a fence.
    if (match && (match[1][0] !== '`' || !match[2].includes('`'))) {
      onOpen?.(index, match[2]);
      fence = { marker: match[1][0], length: match[1].length };
      return true;
    }
    return false;
  });
}

/** The quote and list markers before a line's own text. */
const CONTAINER = /^(?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*/

/**
 * `markdown` with each fenced block that draws (a card, a diagram) written as `name`, in a quote or a list too: its
 * source is not what it shows. Call it while the lines are still lines.
 */
export function nameFigures(markdown: string, name: string): string {
  const lines = markdown.split(/\r\n?|\n/)
  const opened: { at: number; figure: boolean }[] = []
  const mask = fencedLineMask(lines.map(line => line.replace(CONTAINER, '')).join('\n'), (at, info) => {
    opened.push({ at, figure: /^(?:html-render|mermaid|svg)(?:\s|$)/i.test(info.trimStart()) })
  })
  // Last first, so the earlier blocks keep their line numbers.
  for (let i = opened.length - 1; i >= 0; i--) {
    const { at, figure } = opened[i]!
    if (!figure) continue
    let end = at + 1
    while (mask[end] && end !== opened[i + 1]?.at) end++
    lines.splice(at, end - at, CONTAINER.exec(lines[at]!)![0] + name)
  }
  return lines.join('\n')
}
