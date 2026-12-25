const BACKDROP = ":scope > :is(.gg-sheet-backdrop, .gg-dialog-backdrop, [data-slot='sheet-overlay'], [data-slot='dialog-overlay'])"
const MARK = 'data-page-dialog'

/**
 * @@@session-frame-layer — the session page's popups are drawn inside the frame's stacking context, so no z-index of
 * theirs passes the notice stack, which sits under every dialog. While one of them is modal the frame is
 * marked and rises to the modal layer (EmdashSessionFrame.css). A modal is a portal in the mount with a backdrop as its
 * child. Only the mount's own children and each portal's own children are watched: nothing the page draws while an
 * answer streams is looked at, and no selector has to be matched for it.
 */
export function markModalFrame(mount: HTMLElement): () => void {
  const frame = () => mount.closest('[data-emdash-slot]')
  const update = () => {
    const modal = [...mount.children].some(child => child.hasAttribute('data-base-ui-portal') && child.querySelector(BACKDROP))
    frame()?.toggleAttribute(MARK, modal)
  }
  const portals = new MutationObserver(update)
  const watch = (node: Node) => {
    if (node instanceof Element && node.hasAttribute('data-base-ui-portal')) portals.observe(node, { childList: true })
  }
  const children = new MutationObserver(records => {
    records.forEach(record => record.addedNodes.forEach(watch))
    update()
  })
  children.observe(mount, { childList: true })
  mount.childNodes.forEach(watch)
  update()
  return () => {
    children.disconnect()
    portals.disconnect()
    frame()?.removeAttribute(MARK)
  }
}
