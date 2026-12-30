// @@@scrolled-drag-regions - Electron cuts the window-drag region out of every box that has an app-region, in document
// order, and clips none of them to its scroll box (electron#55476). A link or button scrolled up out of a list still holds
// its no-drag hole in the title strip above, where nobody can see it: the window would not drag there. So a box that has
// been scrolled is marked, and nothing inside it counts (styles/tokens.css @@@scrolled-drag-regions).
// 'under-drag': the box itself lies in a drag region (the chat list, the tab strip). It becomes the one no-drag box, so
// what it holds still takes clicks.

const ATTRIBUTE = 'data-window-scrolled'
/** Every way the product declares a drag region (tokens.css @@@open-layer-no-drag names the same ones). */
const DRAG_REGION = '.window-drag-region, .gg-pane-header, .gg-titlebar, .gugu-auth-page, .gugu-auth-window-drag, .\\[-webkit-app-region\\:drag\\]'

/** Marks the document's scrolled boxes; each window has its own document and installs its own. */
export function installScrolledDragRegions(target: Document): () => void {
  const onScroll = (event: Event): void => {
    const box = event.target as Element
    // The page itself does not scroll in the app's shell. (nodeType, not instanceof: a pop-out has its own Element.)
    if (box.nodeType !== 1) return
    if (box.scrollTop === 0 && box.scrollLeft === 0) box.removeAttribute(ATTRIBUTE)
    else if (!box.hasAttribute(ATTRIBUTE)) box.setAttribute(ATTRIBUTE, box.closest(DRAG_REGION) ? 'under-drag' : '')
  }
  target.addEventListener('scroll', onScroll, { capture: true, passive: true })
  return () => target.removeEventListener('scroll', onScroll, { capture: true })
}
