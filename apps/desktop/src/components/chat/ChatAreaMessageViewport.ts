import { useEffect, useImperativeHandle, useRef, type MouseEvent, type ReactNode, type Ref, type RefObject } from 'react'
import { isDom } from '@shared/dom-realm'
import { useMentionJump, type MentionJumpScope } from './useMentionJump'
import { useMessageListViewport } from './useMessageListViewport'

type Viewport = ReturnType<typeof useMessageListViewport> & ReturnType<typeof useMentionJump> & { emptyMessageViewport: RefObject<HTMLDivElement | null> }
export type ChatViewportHandle = Pick<Viewport, 'pinToBottom' | 'revealMessage'> & { onMessageAreaTap: (event: MouseEvent<HTMLDivElement>) => void }

// Keep scroller replacement and position reports local to the transcript.
export function ChatAreaMessageViewport({ options, mentionScope, dismissMobileComposer, handle, children }: {
  options: Omit<Parameters<typeof useMessageListViewport>[0], 'presented' | 'isAtBottomRef'>
  mentionScope: MentionJumpScope
  dismissMobileComposer: RefObject<(() => void) | null>
  handle: Ref<ChatViewportHandle>
  children: (viewport: Viewport) => ReactNode
}) {
  // Reset on a switch or reopen before the viewport can claim a saved position, even while its row is loading.
  const isAtBottomRef = useRef(true)
  useEffect(() => { isAtBottomRef.current = true }, [options.activationKey])
  const viewport = useMessageListViewport({ ...options, isAtBottomRef, presented: mentionScope.presented })
  const { mentions, dismissUnread } = useMentionJump({ ...mentionScope, chatId: options.chatId,
    entry: options.line.unreadEntry, conversationOpening: options.line.unreadOpening, messages: options.line.messages, scrollerRef: viewport.scrollerRef,
    landed: !viewport.unreadNavigationPending && viewport.openLocation() !== null, onError: options.onError })
  const emptyMessageViewport = useRef<HTMLDivElement>(null)

  const onMessageAreaTap = (event: MouseEvent<HTMLDivElement>) => {
    const element = viewport.scrollerRef.current ?? emptyMessageViewport.current
    if (!element || !isDom(event.target, 'Node') || !element.contains(event.target)) return
    const selection = element.ownerDocument.getSelection()
    if (selection && !selection.isCollapsed && element.contains(selection.anchorNode)) return
    // A click follows a tap, not a scroll or long press. Never consume the
    // event: the same tap may be opening a link or toggling a reaction.
    dismissMobileComposer.current?.()
  }

  useImperativeHandle(handle, () => ({ pinToBottom: viewport.pinToBottom, revealMessage: viewport.revealMessage, onMessageAreaTap }))
  return children({ ...viewport, mentions, dismissUnread, emptyMessageViewport })
}
