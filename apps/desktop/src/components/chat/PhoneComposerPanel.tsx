import { useEffect, type ReactNode } from 'react'
import { useBackLayer } from '../ui/sheetStack'
import './phoneComposerPanel.css'

/** The two phone chat pickers occupy precisely one in-flow keyboard slot below the composer. */
export function PhoneComposerPanel({ id, onClose, children }: { id: string; onClose: () => void; children: ReactNode }) {
  const isTop = useBackLayer(onClose)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !isTop()) return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isTop, onClose])
  return <div id={id} className="gg-phone-composer-panel" data-testid="chat-composer-phone-panel">
    <div className="gg-phone-composer-panel-scroll">{children}</div>
  </div>
}
