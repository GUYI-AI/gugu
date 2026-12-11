import { useEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react'
import { UI_EVENTS } from '../lib/uiEvents'
import type { UnreadLocatorCommit } from '../lib/chatUnreadLocatorWindow'
import type { UnreadMessageRevealRequest } from '../lib/chatUnreadLocator'
import { isElementVisible } from '@/lib/elementVisibility'
import { albumMemberPosition } from '@/components/chat/messageAlbum'

function isVisibleWithinSurface(row: HTMLElement, surface: HTMLElement): boolean {
  if (!row.isConnected || !surface.isConnected || row.getClientRects().length === 0 || surface.getClientRects().length === 0) return false
  // checkVisibility 认 display / visibility / content-visibility(藏起来的常驻面,lib/retainedSurface.ts)整条祖先链。
  if (!isElementVisible(row)
    || Number.parseFloat(window.getComputedStyle(surface).opacity || '1') < 0.99) return false
  const rowRect = row.getBoundingClientRect()
  const surfaceRect = surface.getBoundingClientRect()
  return rowRect.width > 0 && rowRect.height > 0
    && rowRect.bottom > surfaceRect.top && rowRect.top < surfaceRect.bottom
    && rowRect.right > surfaceRect.left && rowRect.left < surfaceRect.right
}

function findVisibleUnreadMessageRow(
  surface: HTMLElement | null,
  messageId: string,
): HTMLElement | null {
  if (!surface) return null
  const row = Array.from(surface.querySelectorAll<HTMLElement>('[data-msg-id]'))
    .find((element) => element.dataset.msgId === messageId)
  return row && isVisibleWithinSurface(row, surface) ? row : null
}

/** Unread navigation uses the same pre-paint anchor landing as source-message navigation. */
export function useUnreadLocatorNavigation(input: {
  activeChatId: string | null
  navigationTarget?: boolean
  enabled?: boolean
  onNavigate?: () => void
  scrollerRef: RefObject<HTMLElement | null>
  revealMessage: (messageId: string, commit?: UnreadLocatorCommit) => Promise<void>
  setFlashMessageId: (id: string | null) => void
  flashTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>
}): boolean {
  const { activeChatId, navigationTarget = false, enabled = true, onNavigate, scrollerRef,
    revealMessage, setFlashMessageId, flashTimerRef } = input
  const [pending, setPending] = useState<UnreadMessageRevealRequest | null>(null)
  const started = useRef<UnreadMessageRevealRequest | null>(null)
  const currentChat = useRef(activeChatId)
  currentChat.current = activeChatId

  useEffect(() => {
    const onUnreadMessage = (event: Event) => {
      const detail = (event as CustomEvent<Partial<UnreadMessageRevealRequest>>).detail
      if (detail?.chatId !== activeChatId) return
      const target = detail.viewport ?? 'primary'
      if (target === 'primary' ? !navigationTarget : target !== scrollerRef.current) return
      if (typeof detail.chatId !== 'string'
        || typeof detail.messageId !== 'string' || typeof detail.messageSeq !== 'number'
        || typeof detail.token !== 'string' || typeof detail.confirm !== 'function' || typeof detail.reject !== 'function') return
      const request = detail as UnreadMessageRevealRequest
      onNavigate?.()
      setPending((previous) => {
        if (previous && previous.token !== request.token) previous.reject(new Error('Unread navigation was superseded'))
        return request
      })
    }
    window.addEventListener(UI_EVENTS.openUnreadMessage, onUnreadMessage)
    return () => window.removeEventListener(UI_EVENTS.openUnreadMessage, onUnreadMessage)
  }, [activeChatId, scrollerRef, navigationTarget, onNavigate])

  useEffect(() => {
    if (!pending || !enabled || started.current === pending) return
    const finish = (error?: unknown) => {
      if (error !== undefined) pending.reject(error)
      else pending.confirm(pending.messageId)
      setPending((current) => current === pending ? null : current)
    }
    const isCurrent = (chatId: string | null) => chatId === pending.chatId && (!pending.isCurrent || pending.isCurrent())
    const superseded = () => finish(new DOMException('Unread navigation was superseded', 'AbortError'))
    if (!isCurrent(activeChatId)) return superseded()
    started.current = pending
    // Set the anchor before replacing its window so the new list lands before paint.
    void revealMessage(pending.messageId, pending.commit).then(() => {
      if (!isCurrent(currentChat.current)) return superseded()
      const row = findVisibleUnreadMessageRow(scrollerRef.current, pending.messageId)
      const member = pending.visibleAlbumMember
      if (!row || (member && !row.querySelector<HTMLElement>('[data-mention-album-members]')
        ?.dataset.mentionAlbumMembers?.split(' ').includes(albumMemberPosition(member.message_id, member.seq)))) {
        return finish(new Error('Unread locator ' + pending.messageId + ' is not visible in ' + pending.chatId))
      }
      setFlashMessageId(pending.messageId)
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current)
      // Same highlight duration as tokens.css and source-message reveal.
      flashTimerRef.current = setTimeout(() => setFlashMessageId(null), 1400)
      finish()
    }, finish)
  }, [activeChatId, enabled, pending, revealMessage, scrollerRef, setFlashMessageId, flashTimerRef])
  return pending !== null && pending.chatId === activeChatId
}
