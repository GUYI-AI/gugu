import type { Nodes } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

const FIGURE = /^(?:html-render|mermaid|svg)$/i
const parser = unified().use(remarkParse)

/**
 * `markdown` with each block that draws (a card, a diagram) written as `name`: its source is not what it shows. Found by
 * the block parser the chat reads Markdown with, so one in a quote or a list counts. Call it while the lines are still lines.
 */
export function nameFigures(markdown: string, name: string): string {
  if (!/(?:`{3}|~{3})[ \t]*(?:html-render|mermaid|svg)/i.test(markdown)) return markdown
  const found: Nodes[] = []
  const visit = (node: Nodes) => {
    if (node.type === 'code' && node.lang && FIGURE.test(node.lang)) found.push(node)
    else if ('children' in node) node.children.forEach(visit)
  }
  visit(parser.parse(markdown))
  return found.reduceRight((text, { position }) => text.slice(0, position!.start.offset) + name + text.slice(position!.end.offset), markdown)
}
