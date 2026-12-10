import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { registerKeyLayer } from '@renderer/lib/commands/keyboard-dispatcher'
import { useBackLayer } from '../ui/sheetStack'
import './phoneComposerPanel.css'

/** The two phone chat pickers occupy precisely one in-flow keyboard slot below the composer. */
export function PhoneComposerPanel({ id, onClose, height, occupied, children }: {
  id: string; onClose: () => void; height: number; occupied: number; children: ReactNode
}) {
  const isTop = useBackLayer(onClose)
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    panel.current?.style.setProperty('--gg-phone-picker-height', `${height}px`)
    panel.current?.style.setProperty('--gg-phone-picker-occupied', `${occupied}px`)
  }, [height, occupied])
  useEffect(() => registerKeyLayer(event => {
    if (event.key !== 'Escape' || event.defaultPrevented || !isTop()) return
    event.preventDefault()
    onClose()
  }), [isTop, onClose])
  return <div ref={panel} id={id} className="gg-phone-composer-panel" data-testid="chat-composer-phone-panel">
    <div className="gg-phone-composer-panel-scroll">{children}</div>
  </div>
}
