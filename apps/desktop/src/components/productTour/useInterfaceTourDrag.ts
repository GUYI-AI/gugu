import { useEffect } from 'react'
import { TOUR_AGENT_SPLIT } from '@/lib/productTourTask'

const YIELD_TO_DRAG = 'data-product-tour-dragging'

export function useInterfaceTourDrag(edge: HTMLElement | undefined, row: HTMLElement | undefined,
  chatId: string | undefined, sessionId: string | undefined, onResized: () => void, onSplit: () => void) {
  useEffect(() => {
    if (!edge) return
    const doc = edge.ownerDocument
    let start: { pointer: number; left: number } | undefined
    let frame = 0
    const update = (event: PointerEvent) => {
      if (event.button !== 0) return
      start = { pointer: event.pointerId, left: edge.getBoundingClientRect().left }
      doc.documentElement.setAttribute(YIELD_TO_DRAG, '')
    }
    const end = (event: Event) => {
      if (!start || (event instanceof PointerEvent && start.pointer !== event.pointerId)) return
      const left = start.left
      start = undefined
      doc.documentElement.removeAttribute(YIELD_TO_DRAG)
      if (event.type === 'pointerup') frame = requestAnimationFrame(() => {
        if (edge.getBoundingClientRect().left !== left) onResized()
      })
    }
    edge.addEventListener('pointerdown', update)
    for (const name of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(name, end, true)
    return () => {
      edge.removeEventListener('pointerdown', update)
      for (const name of ['pointerup', 'pointercancel', 'blur']) window.removeEventListener(name, end, true)
      if (start) doc.documentElement.removeAttribute(YIELD_TO_DRAG)
      cancelAnimationFrame(frame)
    }
  }, [edge, onResized])

  useEffect(() => {
    if (!row || !chatId || !sessionId) return
    const { ownerDocument: doc } = row
    const end = () => doc.documentElement.removeAttribute(YIELD_TO_DRAG)
    const begin = (event: DragEvent) => {
      if (event.target instanceof Node && row.contains(event.target)) doc.documentElement.setAttribute(YIELD_TO_DRAG, '')
    }
    const placed = (event: Event) => {
      const split = (event as CustomEvent<{ chatId: string; sessionId: string }>).detail
      if (!doc.documentElement.hasAttribute(YIELD_TO_DRAG) || split.chatId !== chatId || split.sessionId !== sessionId) return
      end()
      onSplit()
    }
    doc.addEventListener('dragstart', begin, true)
    doc.addEventListener('dragend', end, true)
    window.addEventListener(TOUR_AGENT_SPLIT, placed)
    return () => {
      doc.removeEventListener('dragstart', begin, true)
      doc.removeEventListener('dragend', end, true)
      window.removeEventListener(TOUR_AGENT_SPLIT, placed)
      end()
    }
  }, [row, chatId, sessionId, onSplit])
}
