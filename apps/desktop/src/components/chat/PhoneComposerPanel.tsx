import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { registerKeyLayer } from '@renderer/lib/commands/keyboard-dispatcher'
import { useBackLayer } from '../ui/sheetStack'
import './phoneComposerPanel.css'

/** The signed group fills the measured keyboard slot; other surfaces keep their content-sized picker. */
export function PhoneComposerPanel({ id, onClose, height, occupied, children }: {
  id: string; onClose: () => void; height?: number; occupied?: number; children: ReactNode
}) {
  const isTop = useBackLayer(onClose)
  const panel = useRef<HTMLDivElement>(null)
  // A keyboard that is up already holds the editor in place; the tray is uncovered as it leaves.
  const [rises] = useState(!occupied)
  useLayoutEffect(() => {
    const style = panel.current?.style
    if (height === undefined) {
      style?.removeProperty('--gg-phone-picker-height')
      style?.removeProperty('--gg-phone-picker-occupied')
      return
    }
    style?.setProperty('--gg-phone-picker-height', `${height}px`)
    style?.setProperty('--gg-phone-picker-occupied', `${occupied ?? 0}px`)
  }, [height, occupied])
  useEffect(() => registerKeyLayer(event => {
    if (event.key !== 'Escape' || event.defaultPrevented || !isTop()) return
    event.preventDefault()
    onClose()
  }), [isTop, onClose])
  return <div ref={panel} id={id} className="gg-phone-composer-panel" data-phone-keyboard-slot={height !== undefined || undefined} data-phone-panel-rises={rises || undefined} data-testid="chat-composer-phone-panel">
    <div className="gg-phone-composer-panel-scroll">{children}</div>
  </div>
}
