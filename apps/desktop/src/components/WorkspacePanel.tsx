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
import { subscribeWindowSignal } from '@/lib/windowSignal'
import { UI_EVENTS } from '@/lib/uiEvents'
import { PAGE_MODAL_FRAME, Sheet } from './ui/Sheet'
import { SheetPopup } from './ui/sheetStack'

const log = rendererLogger('workspace/panel')
const panelLayer = 'var(--z-settings, 50)'
const modalLayer = 'var(--z-settings-modal)'

// A modal owns pointer input and keyboard focus. A workspace slot behind it cannot receive either.
function overDialog(): boolean {
  return !!document.querySelector('[role="dialog"][aria-modal="true"]')
}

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
  const [modal, setModal] = useState(overDialog)
  const [frame, setFrame] = useState<HTMLDivElement | null>(null)
  const inDialog = !child && modal
  // Navigation changes the callback. Keep one window for the lifetime of the panel.
  const close = useRef(onClose)
  useLayoutEffect(() => { close.current = onClose }, [onClose])

  useLayoutEffect(() => {
    // A second entry may arrive from a dialog opened over an already visible panel.
    const reveal = () => {
      if (child) child.win.focus()
      else if (!modal && overDialog()) setModal(true)
    }
    window.addEventListener(UI_EVENTS.openOrganization, reveal)
    const stop = !child && !modal ? subscribeWindowSignal(UI_EVENTS.revealWorkspace, () => close.current()) : undefined
    return () => {
      stop?.()
      window.removeEventListener(UI_EVENTS.openOrganization, reveal)
    }
  }, [child, modal])

  useLayoutEffect(() => {
    if (inDialog && !frame) return
    const host = child?.root ?? (inDialog ? frame : surface) ?? document.body
    page.style.position = host === document.body ? 'fixed' : 'absolute'
    page.style.zIndex = child || inDialog ? 'auto' : panelLayer
    host.append(page)
    panel.current?.focus({ preventScroll: true })
    return () => page.remove()
  }, [page, child, surface, inDialog, frame])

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
    if (child) { setModal(overDialog()); setChild(null); window.focus(); return }
    const prepared = takeWindow({ width: 1176, height: 828 }, undefined)
    if (prepared) setChild(prepared)
    else log.warn({}, 'Cannot open panel window')
  }
  // Keep the portal in the same place in the React tree when its DOM parent changes.
  const content = createPortal(<UiPortalContainerProvider value={child?.layer} zIndex={inDialog ? modalLayer : child ? undefined : panelLayer}>
    <SheetPopup.Provider value={inDialog ? frame?.closest<HTMLElement>('[role="dialog"]') ?? null : null}>
      <section ref={panel} aria-label={title} tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 outline-none"
        onKeyDown={event => {
          if (inDialog || event.key !== 'Escape' || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return
          event.preventDefault()
          if (!onEscape()) onClose()
        }}>
        {children({ detached: !!child, toggle, icon: child ? <ReturnToWindow size={18} /> : <PopOutWindow size={18} /> })}
      </section>
    </SheetPopup.Provider>
  </UiPortalContainerProvider>, page)
  return <>
    {inDialog && <Sheet {...PAGE_MODAL_FRAME} zIndex={modalLayer} ariaLabel={title} onClose={onClose} onEscape={onEscape}>
      <div className="relative flex size-full min-h-0 min-w-0" ref={setFrame} />
    </Sheet>}
    {content}
  </>
}
