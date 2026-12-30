import { useRef, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives'
import type { WorkspacePanelProps } from '@gugu/edition-api/contract/renderer'
import { AUX_WINDOW_SHOW } from '@shared/aux-window'
import { finishOpening, takeWindow } from '@renderer/app/aux-window-pool'
import { PopOutWindow, ReturnToWindow } from '@/lib/icons'
import { readShellSlots } from '@/lib/shellSlots'
import { desktopIpc } from '@/platform/desktopIpc'
import { rendererLogger } from '@/lib/log'

const log = rendererLogger('workspace/panel')

/** Keep the portal target and its React tree alive when the page changes windows. */
export function WorkspacePanel({ title, onClose, onEscape, children }: WorkspacePanelProps) {
  const slots = readShellSlots()
  const surface = useSyncExternalStore(
    listener => slots?.subscribeSlots(listener) ?? (() => undefined),
    () => slots?.getSlots().get('workspace-panel'),
  )
  const [page] = useState(() => {
    const element = document.createElement('div')
    element.className = 'inset-0 flex min-h-0 min-w-0 overflow-hidden'
    return element
  })
  const [child, setChild] = useState<ReturnType<typeof takeWindow>>(null)
  const panel = useRef<HTMLElement>(null)
  // Navigation changes the callback. Keep one window for the lifetime of the panel.
  const close = useRef(onClose)
  useLayoutEffect(() => { close.current = onClose }, [onClose])

  useLayoutEffect(() => {
    const host = child?.root ?? surface ?? document.body
    page.style.position = host === document.body ? 'fixed' : 'absolute'
    page.style.zIndex = child ? 'auto' : 'var(--z-settings, 50)'
    host.append(page)
    panel.current?.focus({ preventScroll: true })
    return () => page.remove()
  }, [page, child, surface])

  useLayoutEffect(() => {
    if (!child) return
    const { win, name } = child
    const gone = () => close.current()
    win.addEventListener('pagehide', gone)
    const ipc = desktopIpc()
    if (ipc) {
      void ipc.invoke(AUX_WINDOW_SHOW, name).catch((error: unknown) => {
        log.error({ error }, 'Cannot show panel window')
        setChild(current => current === child ? null : current)
      }).finally(() => finishOpening(win))
    } else win.focus()
    return () => {
      win.removeEventListener('pagehide', gone)
      finishOpening(win)
      child.dispose()
      if (!win.closed) win.close()
    }
  }, [child])

  useLayoutEffect(() => {
    if (child) child.win.document.title = title
  }, [child, title])

  const toggle = () => {
    if (child) { setChild(null); window.focus(); return }
    const prepared = takeWindow({ width: 1176, height: 828 }, undefined)
    if (prepared) setChild(prepared)
    else log.warn({}, 'Cannot open panel window')
  }
  return createPortal(<UiPortalContainerProvider value={child?.layer}>
    <section ref={panel} aria-label={title} tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 outline-none"
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return
        event.preventDefault()
        if (!onEscape()) onClose()
      }}>
      {children({ detached: !!child, toggle, icon: child ? <ReturnToWindow size={18} /> : <PopOutWindow size={18} /> })}
    </section>
  </UiPortalContainerProvider>, page)
}
