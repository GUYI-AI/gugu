type DomKinds = {
  Node: Node
  Element: Element
  HTMLElement: HTMLElement
  HTMLInputElement: HTMLInputElement
  HTMLTextAreaElement: HTMLTextAreaElement
  HTMLIFrameElement: HTMLIFrameElement
  ShadowRoot: ShadowRoot
}

const HTML = 'http://www.w3.org/1999/xhtml'
const TAG: Partial<Record<keyof DomKinds, string>> = {
  HTMLInputElement: 'input', HTMLTextAreaElement: 'textarea', HTMLIFrameElement: 'iframe',
}

/**
 * `value instanceof <kind>`, judged by what the node is rather than which window's classes made it. A popped-out
 * window's DOM is drawn by this renderer through a portal: nodes created there carry that window's classes, and nodes
 * created here and moved in (an editor's own element) keep this window's, so no single window's `instanceof` is right
 * for both.
 */
export function isDom<K extends keyof DomKinds>(value: unknown, kind: K): value is DomKinds[K] {
  if (typeof value !== 'object' || value === null || !('ownerDocument' in value)) return false
  const node = value as Partial<Element & ShadowRoot>
  if (typeof node.nodeType !== 'number') return false
  if (kind === 'Node') return true
  if (kind === 'ShadowRoot') return node.nodeType === 11 && 'host' in node
  if (node.nodeType !== 1) return false
  if (kind === 'Element') return true
  return node.namespaceURI === HTML && (TAG[kind] === undefined || node.localName === TAG[kind])
}
