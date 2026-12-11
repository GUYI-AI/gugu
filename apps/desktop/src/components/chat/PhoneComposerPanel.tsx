import { useEffect, type ReactNode } from 'react'
import { registerKeyLayer } from '@renderer/lib/commands/keyboard-dispatcher'
import { useBackLayer } from '../ui/sheetStack'
import './phoneComposerPanel.css'

/** The two phone chat pickers share one in-flow slot below the composer, where the keyboard would be. */
export function PhoneComposerPanel({ id, onClose, children }: { id: string; onClose: () => void; children: ReactNode }) {
  const isTop = useBackLayer(onClose)
  useEffect(() => registerKeyLayer(event => {
    if (event.key !== 'Escape' || event.defaultPrevented || !isTop()) return
    event.preventDefault()
    onClose()
  }), [isTop, onClose])
  return <div id={id} className="gg-phone-composer-panel" data-testid="chat-composer-phone-panel">
    <div className="gg-phone-composer-panel-scroll">{children}</div>
  </div>
}
