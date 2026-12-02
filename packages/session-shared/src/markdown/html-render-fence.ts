import type { Nodes, Root } from 'mdast'

/** Invalid figure fences remain readable code, including words from their info line. Applies inside quotes too. */
export function remarkHtmlRenderFenceSources() {
  return (tree: Root) => {
    const visit = (node: Nodes) => {
      if (node.type === 'code' && node.lang?.toLowerCase() === 'html-render') {
        const meta = node.meta?.trim() ?? ''
        const markup = node.value.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
        const hasElement = /<[a-z][a-z0-9:-]*(?:\s[^<>]*?)?\s*\/?>/i.test(markup)
        if ((!meta || /^height=\d+$/.test(meta)) && hasElement) return
        // The language badge alone would discard the metastring, including quoted instructions after the fence.
        node.value = `${node.lang}${node.meta ? ` ${node.meta}` : ''}\n${node.value}`
        node.lang = 'text'
        node.meta = null
      } else if ('children' in node) {
        for (const child of node.children) visit(child)
      }
    }
    visit(tree)
  }
}
