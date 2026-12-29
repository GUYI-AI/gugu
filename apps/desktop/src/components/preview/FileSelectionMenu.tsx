import { useContext, useLayoutEffect, useRef } from 'react'
import { SurfaceShownContext } from '@/lib/retainedSurface'
import { closeOnOutsidePress } from '@gugu/session-shared/open-layer'
import type { FileSelectionAction, SelectionMenuItem } from '@/session/shared/extensions/file-selection'
import { drawSelectionMenu, placeSelectionMenu } from '@/session/shared/extensions/selection-menu-dom'
import { bindSelectionToolbar } from './selection-toolbar-focus'
import { copyTextWithFeedback } from '@/lib/copyTextWithFeedback'

export type AgentSelection = { label: string; press: (words: string) => void }

/**
 * The host's previews' selection menu (a text file's, a document's): the same DOM an App page's runtime draws
 * (selection-menu-dom.ts), from the same table (`selectionMenu`), placed by the same rule — again as the preview scrolls
 * or the selection's box is drawn anew, in the same frame. Copy is done here; what Cite and Comment (`onSend`) do is the
 * caller's (the conversation's composer, or its comment box).
 */
export function FileSelectionMenu({ items, text, anchor, container, onCite, onSend, onClose, agent }: {
  items: readonly SelectionMenuItem[]
  text: string
  /** The selection's box on screen, read again as it moves. */
  anchor: () => DOMRect
  container?: HTMLElement | null
  onCite?: () => void
  onSend?: () => void
  onClose: () => void
  agent?: { label: string; press: () => void }
}) {
  const shown = useContext(SurfaceShownContext)
  const agentLabel = agent?.label
  const latest = useRef({ text, anchor, onCite, onSend, onClose, agent })
  latest.current = { text, anchor, onCite, onSend, onClose, agent }
  const placed = useRef<() => void>(() => undefined)
  // Drawn again (a document in a frame tells its selection's new box): placed again, in the same frame.
  useLayoutEffect(() => placed.current())
  useLayoutEffect(() => {
    if (!shown) return
    const host = container ?? document.body
    const doc = host.ownerDocument
    const run = (action: FileSelectionAction) => {
      const { text: words, onCite: cite, onSend: send, onClose: close } = latest.current
      if (action === 'copy') void copyTextWithFeedback(words).catch(() => undefined)
      else (action === 'cite' ? cite : send)?.()
      close()
    }
    const menu = drawSelectionMenu(doc, items, Boolean(text), run, agentLabel ? { label: agentLabel, press: () => {
      latest.current.agent?.press()
      latest.current.onClose()
    } } : undefined)
    host.append(menu)
    const view = doc.defaultView!
    const place = () => {
      const at = latest.current.anchor()
      placeSelectionMenu(menu, { x: at.x, y: at.y, width: at.width, height: at.height }, { width: view.innerWidth, height: view.innerHeight })
    }
    place()
    placed.current = place
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      latest.current.onClose()
    }
    const removeKeys = bindSelectionToolbar(menu)
    doc.addEventListener('scroll', place, true)
    view.addEventListener('resize', place)
    const dismissal = closeOnOutsidePress(doc, event => event.composedPath().includes(menu), () => latest.current.onClose())
    doc.addEventListener('keydown', keydown, true)
    return () => {
      placed.current = () => undefined
      removeKeys()
      menu.remove()
      doc.removeEventListener('scroll', place, true)
      view.removeEventListener('resize', place)
      dismissal()
      doc.removeEventListener('keydown', keydown, true)
    }
  }, [shown, items, text, container, agentLabel])
  return null
}
