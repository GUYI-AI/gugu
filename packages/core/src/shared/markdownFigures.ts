import type { Nodes } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'

const FIGURE = /^(?:html-render|mermaid|svg)$/i

/**
 * `markdown` with each fenced block that draws (a card, a diagram) written as `name`: its source is not what it shows.
 * Blocks are found by the parser the chat reads Markdown with (micromark), so one ends here where it ends on screen.
 * Call it while the lines are still lines.
 */
export function nameFigures(markdown: string, name: string): string {
  // Only a fence is asked of the raw text: its language may be written escaped (`html&#45;render`), and the parser decodes it.
  if (!/`{3}|~{3}/.test(markdown)) return markdown
  const found: Nodes[] = []
  const visit = (node: Nodes) => {
    if (node.type === 'code' && node.lang && FIGURE.test(node.lang)) found.push(node)
    else if ('children' in node) node.children.forEach(visit)
  }
  visit(fromMarkdown(markdown))
  return found.reduceRight((text, { position }) => text.slice(0, position!.start.offset) + name + text.slice(position!.end.offset), markdown)
}
