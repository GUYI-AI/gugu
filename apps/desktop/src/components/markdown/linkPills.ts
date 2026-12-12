import { linkPillTarget } from '@gugu/core/shared/ui/guguLink'
import type { Element, Root } from 'hast'
import { FILE_PILL_CLASS } from './filePills'

/**
 * Chat link pills: in a chat bubble, a link to a folder file, a chat or topic, one message or a session is drawn in place as the
 * file mention chip (MentionPill), as Discord draws a channel or message link. Runs after sanitizing, like the file pill
 * pass; an `@` file pill already is one.
 */
export const LINK_PILL_CLASS = 'gg-link-pill'

export { linkPillTarget }

export function rehypeLinkPills() {
  return (tree: Root) => mark(tree)
}

function mark(parent: Root | Element): void {
  for (const [index, node] of parent.children.entries()) {
    if (node.type !== 'element') continue
    const href = node.properties?.href
    const classes = Array.isArray(node.properties?.className) ? node.properties.className : []
    const file = classes.includes(FILE_PILL_CLASS)
    if (node.tagName !== 'a' || typeof href !== 'string' || (!file && !linkPillTarget(href))) {
      mark(node)
      continue
    }
    if (!file) node.properties.className = [...classes, LINK_PILL_CLASS]

    // Keep punctuation in the pill's line box, outside its click and copy target.
    const next = parent.children[index + 1]
    if (next?.type !== 'text') continue
    const tail = next.value.match(/^[，、。；：！？…,.!?:;\p{Pe}\p{Pf}]+/u)?.[0]
    if (!tail) continue
    next.value = next.value.slice(tail.length)
    parent.children[index] = {
      type: 'element', tagName: 'span', properties: { className: ['gg-md-pill-tail'] },
      children: [node, { type: 'text', value: tail }],
    }
  }
}
