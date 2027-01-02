import { useLayoutEffect, useRef } from 'react'

function updateEdges(node: HTMLSpanElement) {
  const offset = Math.abs(node.scrollLeft)
  node.toggleAttribute('data-before', offset > 1)
  node.toggleAttribute('data-after', node.scrollWidth - node.clientWidth - offset > 1)
}

/** Native horizontal scrolling keeps taps on the surrounding details button. */
export function ScrollableChatTitle({ name }: { name: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    node.scrollLeft = 0
    updateEdges(node)
    const observer = new ResizeObserver(() => updateEdges(node))
    observer.observe(node)
    return () => observer.disconnect()
  }, [name])
  return <span ref={ref} className="gg-scrollable-chat-title" onScroll={event => updateEdges(event.currentTarget)}>{name}</span>
}
