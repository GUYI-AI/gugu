import type { ContentContextMenu, ContentMenuItem } from '../../session/shared/content-context-menu'
import type { MessageActionTarget } from '../../components/chat/messageActionItems'
import type { MessageStickerSource } from '../../components/chat/sticker-library/messageStickerAction'

export const RENDERER_CONTENT_MENU_OPEN = 'gugu:content-menu-open'
export const RENDERER_MESSAGE_MENU_OPEN = 'gugu:message-menu-open'
let pending: { id: string; resolve: (action: string | null) => void } | null = null

/** A DOM range stays inside the renderer event; it never crosses the host IPC boundary. */
export type RendererContentContextMenu = ContentContextMenu & { selectionRange?: Range }

/** The phone's App frame uses the same content menu presenter as desktop host actions. */
export function showRendererContentMenu(items: ContentMenuItem[], position: { x: number; y: number }, selectionRange?: Range): Promise<string | null> {
  pending?.resolve(null)
  const requestId = crypto.randomUUID()
  return new Promise(resolve => {
    pending = { id: requestId, resolve }
    window.dispatchEvent(new CustomEvent<RendererContentContextMenu>(RENDERER_CONTENT_MENU_OPEN, { detail: { ...position, requestId, items, selectionRange } }))
  })
}

export function finishRendererContentMenu(requestId: string, actionId?: string): boolean {
  if (pending?.id !== requestId) return false
  pending.resolve(actionId ?? null)
  pending = null
  return true
}

/** A message menu asked for by the task timeline, drawn by the app's host with the chat's own MsgMoreMenu. */
export type RendererMessageMenu = MessageActionTarget & { x: number; y: number; requestId: string
  /** A picture the menu is about, for Save as sticker (`messageFileActions`). */
  stickerSource?: MessageStickerSource
  /** The phone: lift this bubble as the chat's long-press menu does. */
  lift?: { bubble: HTMLElement; touchY: number; mine: boolean; selection?: import('../../components/chat/phoneTextSelectionSource').PhoneTextSelectionSource | null } }

export function showRendererMessageMenu(menu: Omit<RendererMessageMenu, 'requestId'>): void {
  window.dispatchEvent(new CustomEvent<RendererMessageMenu>(RENDERER_MESSAGE_MENU_OPEN, { detail: { ...menu, requestId: crypto.randomUUID() } }))
}
