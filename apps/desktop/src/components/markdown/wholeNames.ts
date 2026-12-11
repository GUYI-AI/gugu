import type { Element, ElementContent, Root } from 'hast'

/** A run of Latin letters, digits and path characters with a `-`, `\` or `/` inside: a file name or a path, where a line may otherwise break. */
const NAME = /[\w.%~:@+=#$&\\/-]*[\w%~][\\/-][\w.%~:@+=#$&\\/-]*\w[\w.%~:@+=#$&\\/-]*/g

/**
 * A phone bubble's file names and paths (`config-old.toml`) move to the next line whole: each is a `span.gg-md-nb`
 * (session-shared markdown.css). Links and code keep their own wrapping.
 */
export function rehypeWholeNames() {
  return (tree: Root) => {
    const visit = (parent: Root | Element) => {
      parent.children = (parent.children as ElementContent[]).flatMap((child): ElementContent[] => {
        if (child.type === 'text') return split(child.value)
        if (child.type === 'element' && child.tagName !== 'a' && child.tagName !== 'code' && child.tagName !== 'pre') visit(child)
        return [child]
      })
    }
    visit(tree)
  }
}

function split(text: string): ElementContent[] {
  const out: ElementContent[] = []
  let at = 0
  for (const match of text.matchAll(NAME)) {
    if (match.index > at) out.push({ type: 'text', value: text.slice(at, match.index) })
    out.push({ type: 'element', tagName: 'span', properties: { className: ['gg-md-nb'] }, children: [{ type: 'text', value: match[0] }] })
    at = match.index + match[0].length
  }
  if (at < text.length || !out.length) out.push({ type: 'text', value: text.slice(at) })
  return out
}
