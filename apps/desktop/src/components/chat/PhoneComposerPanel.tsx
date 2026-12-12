import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { registerKeyLayer } from '@renderer/lib/commands/keyboard-dispatcher'
import { useBackLayer } from '../ui/sheetStack'
import type { PhoneTrayMotion } from './use-phone-tray'
import './phoneComposerPanel.css'

/** The attachment tray's one action row and the rule over it (phoneAttach.css). */
const ATTACH_BAR_HEIGHT = 'calc(41px + env(safe-area-inset-bottom, 0px))'

/** The signed group fills the measured keyboard slot, or only the action row when there are no photos; other surfaces keep their content-sized picker. */
export function PhoneComposerPanel({ id, onClose, height, occupied, motion, onFallen, children }: {
  id: string; onClose: () => void; height?: number | 'attach-bar'; occupied?: number; motion?: PhoneTrayMotion; onFallen?: () => void; children: ReactNode
}) {
  const falls = motion === 'falls'
  const isTop = useBackLayer(onClose, !falls)
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const style = panel.current?.style
    if (height === undefined) {
      style?.removeProperty('--gg-phone-picker-height')
      style?.removeProperty('--gg-phone-picker-occupied')
      return
    }
    style?.setProperty('--gg-phone-picker-height', height === 'attach-bar' ? ATTACH_BAR_HEIGHT : `${height}px`)
    style?.setProperty('--gg-phone-picker-occupied', `${occupied ?? 0}px`)
  }, [height, occupied])
  useLayoutEffect(() => {
    if (!falls) return
    let live = true
    // Reading the running animations starts the transition; with reduced motion there is none and the tray goes at once.
    void Promise.allSettled(panel.current!.getAnimations().map(animation => animation.finished)).then(() => { if (live) onFallen?.() })
    return () => { live = false }
  }, [falls, onFallen])
  useEffect(() => registerKeyLayer(event => {
    if (falls || event.key !== 'Escape' || event.defaultPrevented || !isTop()) return
    event.preventDefault()
    onClose()
  }), [falls, isTop, onClose])
  return <div ref={panel} id={id} className="gg-phone-composer-panel" data-phone-keyboard-slot={height !== undefined || undefined} data-phone-panel-motion={motion} inert={falls || undefined} data-testid="chat-composer-phone-panel">
    <div className="gg-phone-composer-panel-scroll">{children}</div>
  </div>
}
