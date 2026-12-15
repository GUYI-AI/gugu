import { useImperativeHandle, useRef, type ComponentProps, type CSSProperties } from 'react'
import { PhoneViewportContext, usePhoneViewport } from './usePhoneViewport'
import './PhoneViewportShell.css'

/** Keep keyboard geometry in shell chrome: resizing must not rerender every retained page. */
export function PhoneViewportShell({ mobile, ref, className, style, children, ...props }: ComponentProps<'div'> & { mobile: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  useImperativeHandle(ref, () => root.current!, [])
  const viewport = usePhoneViewport(mobile)
  // Written with the render, not in an effect: a box inside that follows the keyboard (@@@keyboard-follow) measures
  // itself in its own layout effect, which runs before this shell's.
  const geometry = mobile ? { '--phone-viewport-height': viewport.viewportHeight === null ? '100dvh' : `${viewport.viewportHeight}px`,
    '--phone-viewport-top': `${viewport.viewportOffsetTop}px` } as CSSProperties : null
  return <PhoneViewportContext.Provider value={viewport}>
    <div {...props} ref={root} className={mobile ? `gg-phone-viewport-shell ${className ?? ''}` : className} style={geometry ? { ...style, ...geometry } : style}>{children}</div>
  </PhoneViewportContext.Provider>
}
