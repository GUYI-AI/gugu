import { detectPlatform, matchesKeyboardEvent } from '@tanstack/react-hotkeys'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives'
import { RENDERER_CONTENT_MENU_OPEN, RENDERER_MESSAGE_MENU_OPEN, finishRendererContentMenu, type RendererContentContextMenu, type RendererMessageMenu } from '@/lib/contentContextMenu'
import { desktopIpc } from '@/platform/desktopIpc'
import { CONTENT_CONTEXT_MENU_OPEN, type ContentContextMenu } from '@/session/shared/content-context-menu'
import { useToast } from './toastContext'
import { ContentMenu } from './ContentMenu'
import { PhoneTextSelection } from './chat/PhoneTextSelection'
import { MsgMoreMenu } from './chat/MsgMoreMenu'
import { useHostLayer } from './HostLayer'

/** Only presentation crosses into the renderer; the host retains the captured action closures. */
export function ContentContextMenuHost() {
  // `fromMain`: opened by the main process for content that may be a native web page view (the in-app browser, file
  // viewers, Apps, terminals). That menu is drawn in the host layer above native views, so the page never steps aside
  // (a stepped-aside page swapped for a snapshot flashes on Windows). Menus this document opens itself draw in place.
  const [menu, setMenu] = useState<(RendererContentContextMenu & { fromMain?: boolean }) | null>(null)
  const layer = useHostLayer(!!menu?.fromMain)
  // A lifted (phone) menu stays mounted closed until the next one: its bubble settles back as it closes.
  const [messageMenu, setMessageMenu] = useState<(RendererMessageMenu & { open: boolean }) | null>(null)
  const { toast } = useToast()
  const finish = useCallback((requestId: string, actionId?: string) => {
    setMenu(current => current?.requestId === requestId ? null : current)
    if (finishRendererContentMenu(requestId, actionId)) return
    void desktopIpc()?.rpc['content-context-menu:action']({ requestId, actionId })
      .catch(error => toast(String(error), 'error'))
  }, [toast])

  useEffect(() => {
    const open = (event: Event) => setMenu((event as CustomEvent<RendererContentContextMenu>).detail)
    window.addEventListener(RENDERER_CONTENT_MENU_OPEN, open)
    return () => window.removeEventListener(RENDERER_CONTENT_MENU_OPEN, open)
  }, [])

  useEffect(() => {
    const open = (event: Event) => setMessageMenu({ ...(event as CustomEvent<RendererMessageMenu>).detail, open: true })
    window.addEventListener(RENDERER_MESSAGE_MENU_OPEN, open)
    return () => window.removeEventListener(RENDERER_MESSAGE_MENU_OPEN, open)
  }, [])

  useEffect(() => desktopIpc()?.eventOn(CONTENT_CONTEXT_MENU_OPEN, data => {
    setMenu({ ...(data as ContentContextMenu), fromMain: true })
  }), [])

  // Keys and window blur belong to the document the menu is in: in the layer, this window blurs as the layer takes focus.
  const menuWindow = menu?.fromMain && layer !== undefined ? layer?.ownerDocument.defaultView ?? null : window
  useEffect(() => {
    if (!menu || !menuWindow) return
    const platform = detectPlatform()
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing) return
      const item = menu.items.find(item => item.type !== 'separator' && item.hotkey && matchesKeyboardEvent(event, item.hotkey, platform))
      if (!item || item.type === 'separator') return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (item.enabled !== false) finish(menu.requestId, item.id)
    }
    menuWindow.addEventListener('keydown', keydown, true)
    const blur = () => finish(menu.requestId)
    menuWindow.addEventListener('blur', blur)
    return () => {
      menuWindow.removeEventListener('keydown', keydown, true)
      menuWindow.removeEventListener('blur', blur)
      finish(menu.requestId)
    }
  }, [finish, menu, menuWindow])

  return <>
    {menu && (!menu.fromMain || layer !== null) && <UiPortalContainerProvider value={menu.fromMain ? layer : undefined}>
      <ContentMenu key={menu.requestId} menu={menu} onClose={() => finish(menu.requestId)} onAction={actionId => finish(menu.requestId, actionId)} />
    </UiPortalContainerProvider>}
    {messageMenu && <MessageMenu key={messageMenu.requestId} menu={messageMenu} onClose={() => setMessageMenu(menu => menu?.lift ? { ...menu, open: false } : null)} />}
  </>
}

/** A timeline message's menu: the chat's own, without reactions (a task has nowhere to put one). */
function MessageMenu({ menu: { lift, open, ...menu }, onClose }: { menu: RendererMessageMenu & { open: boolean }; onClose: () => void }) {
  const bubble = useMemo(() => ({ current: lift?.bubble ?? null }), [lift?.bubble])
  const [selecting, setSelecting] = useState(false)
  if (lift) return <>
    <MsgMoreMenu {...menu} hasHoverBar onReact={() => undefined} onClose={onClose}
      onSelectText={lift.selection ? () => setSelecting(true) : undefined}
      lift={{ open, bubble, touchY: lift.touchY, mine: lift.mine }} />
    {selecting && lift.selection && <PhoneTextSelection source={lift.selection} onDone={() => setSelecting(false)} />}
  </>
  return open ? <MsgMoreMenu {...menu} hasHoverBar onReact={() => undefined} onClose={onClose} /> : null
}
