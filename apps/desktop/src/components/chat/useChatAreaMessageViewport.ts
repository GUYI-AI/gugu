import { useCallback, useRef, useState, type MouseEvent } from 'react'
import { isDom } from '@shared/dom-realm'
import { useMentionJump, type MentionJumpScope } from './useMentionJump'
import { useMessageListViewport } from './useMessageListViewport'

export function useChatAreaMessageViewport(options: Parameters<typeof useMessageListViewport>[0], mentionScope: MentionJumpScope) {
  const viewport = useMessageListViewport(options)
  const { mentions, dismissUnread, onAtBottomChange: mentionsAtBottom } = useMentionJump({ ...mentionScope, chatId: options.chatId,
    entry: options.line.unreadEntry, messages: options.line.messages, isAtBottomRef: options.isAtBottomRef, scrollerRef: viewport.scrollerRef,
    atTail: viewport.atTail, landed: !viewport.unreadNavigationPending && viewport.openLocation() !== null, onError: options.onError })
  const listAtBottom = viewport.onAtBottomChange
  const onAtBottomChange = useCallback((atBottom: boolean) => { listAtBottom(atBottom); mentionsAtBottom(atBottom) }, [listAtBottom, mentionsAtBottom])
  const emptyMessageViewport = useRef<HTMLDivElement>(null)
  const dismissMobileComposer = useRef<(() => void) | null>(null)
  const [phonePickerOpen, setPhonePickerOpen] = useState(false)

  const onMessageAreaTap = (event: MouseEvent<HTMLDivElement>) => {
    const element = viewport.scrollerRef.current ?? emptyMessageViewport.current
    if (!element || !isDom(event.target, 'Node') || !element.contains(event.target)) return
    const selection = element.ownerDocument.getSelection()
    if (selection && !selection.isCollapsed && element.contains(selection.anchorNode)) return
    // A click follows a tap, not a scroll or long press. Never consume the
    // event: the same tap may be opening a link or toggling a reaction.
    dismissMobileComposer.current?.()
  }

  return { ...viewport, onAtBottomChange, mentions, dismissUnread, emptyMessageViewport, dismissMobileComposer, phonePickerOpen, setPhonePickerOpen, onMessageAreaTap }
}
