import { redactAll } from '@gugu/session-shared/logger'
import { rendererLogger } from '@/lib/log'
import { platform } from '@/platform'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { hostCatalog } from '../../../shared/host-localization'
import { useLongPress } from '@/hooks/useLongPress'
import { useMobileShell } from '@/hooks/useMobileShell'
import { FALLBACK_LOCALE, matchSupportedLocale } from '../../../shared/locale'
import type { ContentMenuEntry } from '@/session/shared/content-context-menu'
import { FILE_VIEWER_ATTRIBUTE, FILE_VIEWER_MENU_EVENT, fileViewerMenuItems, type FileViewerMenuRequest } from '@/session/shared/preview/file-viewer-menu'
import { ContentMenu } from '../ContentMenu'
import { useToast } from '../toastContext'

const log = rendererLogger('file-viewer/mobile-menu')

type Viewer = { root: HTMLElement; id: string }
type MobileMenu = { requestId: string; x: number; y: number; items: ContentMenuEntry[] }
const viewerAt = (target: EventTarget | null): Viewer | null => {
  if (!(target instanceof Element) || target.closest('[data-file-cite]')) return null
  const root = target.closest<HTMLElement>(`[${FILE_VIEWER_ATTRIBUTE}]`)
  const id = root?.getAttribute(FILE_VIEWER_ATTRIBUTE)
  return root && id ? { root, id } : null
}
const isCurrent = ({ root, id }: Viewer) => root.isConnected && root.getAttribute(FILE_VIEWER_ATTRIBUTE) === id

/** Touch uses the same viewer snapshot and actions as desktop; opaque HTML stays behind its header. */
export function MobileFileContextMenu() {
  const mobile = useMobileShell()
  const { i18n, t } = useTranslation('common')
  const { toast } = useToast()
  const [menu, setMenu] = useState<MobileMenu | null>(null)
  const viewer = useRef<Viewer | null>(null)
  const longPress = useLongPress(at => {
    const captured = viewer.current
    if (!captured || !isCurrent(captured)) return
    const { root } = captured
    const selectionRoot = root.querySelector('[data-file-selection]') ?? root
    const selection = root.ownerDocument.getSelection()
    const text = selection?.anchorNode && selection.focusNode && selectionRoot.contains(selection.anchorNode) && selectionRoot.contains(selection.focusNode) ? selection.toString() : ''
    const context: FileViewerMenuRequest = { action: 'snapshot', requestId: crypto.randomUUID(), selection: { text } }
    root.dispatchEvent(new CustomEvent(FILE_VIEWER_MENU_EVENT, { detail: context }))
    const labels = hostCatalog(matchSupportedLocale(i18n.resolvedLanguage) ?? FALLBACK_LOCALE).fileViewerMenu
    const run = async (action: Parameters<Parameters<typeof fileViewerMenuItems>[2]>[0]) => {
      // A different file may have replaced this viewer while the menu was open.
      if (!isCurrent(captured)) return
      if (action === 'copy') {
        try { await platform.writeClipboardText(context.selection.text) }
        catch (error) {
          log.warn({ error: redactAll(String(error)) }, 'File selection copy failed')
          toast(t('actions.copyFailed'), 'error')
        }
        return
      }
      root.dispatchEvent(new CustomEvent(FILE_VIEWER_MENU_EVENT, { detail: { ...context, action } }))
    }
    setMenu({ ...at, requestId: context.requestId, items: fileViewerMenuItems(context, labels, run) })
  })

  useEffect(() => {
    if (!mobile) return
    // Citable text keeps the platform's selection handles and its own Cite action.
    const down = (event: PointerEvent) => {
      viewer.current = viewerAt(event.target)
      if (viewer.current) longPress.onPointerDown(event)
    }
    const contextMenu = (event: Event) => { if (viewerAt(event.target)) event.preventDefault() }
    const listeners = new AbortController()
    const options = { capture: true, signal: listeners.signal }
    document.addEventListener('pointerdown', down, options)
    document.addEventListener('pointermove', longPress.onPointerMove, options)
    document.addEventListener('pointerup', longPress.onPointerUp, options)
    document.addEventListener('pointercancel', longPress.onPointerCancel, options)
    document.addEventListener('touchend', longPress.onTouchEnd, { ...options, passive: false })
    document.addEventListener('contextmenu', contextMenu, options)
    return () => listeners.abort()
  }, [mobile, longPress])

  if (!mobile || !menu) return null
  return <ContentMenu key={menu.requestId} menu={menu} onClose={() => setMenu(null)} onAction={id => {
    const item = menu.items.find((item): item is Exclude<ContentMenuEntry, { type: 'separator' }> => item.type !== 'separator' && item.id === id)
    if (!item || item.enabled === false) return
    setMenu(null)
    void Promise.resolve().then(item.click).catch(error => toast(String(error), 'error'))
  }} />
}
