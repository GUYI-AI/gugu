import { useContext, type MutableRefObject, type RefObject } from 'react'
import { SurfaceShownContext } from '@/lib/platform/retainedSurface'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { FlowListHandle } from '@/lib/flowList'
import { useUnreadLocatorNavigation } from '../../hooks/useUnreadLocatorNavigation'
import type { ChatContextValue } from '../../store/chatContext'
import { useChatHistoryPagination } from './useChatHistoryPagination'
import { useConversationScrollMemory } from './useConversationScrollMemory'
import { useFollowingTail, useTailPinning } from './useFollowingTail'

type Line = Pick<ChatContextValue, 'messages' | 'messageWindow' | 'unreadEntry' | 'unreadOpening' | 'setFollowingTail' | 'loadMessageAnchor'
  | 'loadOlderMessages' | 'loadNewerMessages' | 'returnToLatestMessages'>

/**
 * Where a chat's message list stands and how it moves, wherever the list is mounted (the chat area, the chat preview card):
 * the reading position it keeps (`remember`), the unread landing it follows (`navigate`), following the tail, paging older
 * and newer as the reader scrolls, and pinning to the latest.
 */
export function useMessageListViewport({ line, chatId, messageIds, listedMessages, resetKey, activationKey, viewportKey, remember, presented,
  navigate, navigationTarget, listRef, isAtBottomRef, setFlashMessageId, flashTimerRef, onError }: {
  line: Line
  chatId: string | null
  messageIds: ReadonlyArray<string>
  listedMessages: readonly MessageItem[]
  resetKey: string
  activationKey: string
  viewportKey: string
  /** Keep and restore the reading position of this viewport. */
  remember: boolean
  /** The list is what this surface shows now (a chat area's chat tab up, no thread over it); a preview card: true. */
  presented: boolean
  /** Follow unread-locator navigation to this chat. */
  navigate: boolean
  navigationTarget: boolean
  listRef: RefObject<FlowListHandle | null>
  isAtBottomRef: MutableRefObject<boolean>
  setFlashMessageId: (id: string | null) => void
  flashTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>
  onError: (error: unknown) => void
}) {
  const { messages, messageWindow, unreadEntry, setFollowingTail, loadMessageAnchor, loadOlderMessages, loadNewerMessages, returnToLatestMessages } = line
  const { scrollerGeneration, scrollerRef, setScrollerRef, prepareForSavedPosition, isPreservingPosition, forgetSavedPosition, openLocation, revealMessage } = useConversationScrollMemory({ listRef,
    chatId, viewportKey, activationKey, enabled: remember, discardSaved: !!unreadEntry,
    messageIds, isAtBottomRef, setFollowingTail, loadMessageAnchor,
  })
  const unreadNavigationPending = useUnreadLocatorNavigation({ activeChatId: chatId, navigationTarget, revealMessage, enabled: navigate, scrollerRef, setFlashMessageId, flashTimerRef })
  const { viewportAtBottom, onAtBottomChange } = useFollowingTail({ resetKey, unreadNavigationPending: !!unreadNavigationPending, hasNewer: !!messageWindow?.hasNewer, loading: !!messageWindow?.loading, isPreservingPosition, isAtBottomRef, setFollowingTail })
  // On screen: the retained surface around it is shown (lib/platform/retainedSurface.ts) and the surface presents the list.
  const shown = useContext(SurfaceShownContext) && presented
  const { readBackError, retryReadBack } = useChatHistoryPagination({ resetKey, messages, enabled: !unreadNavigationPending, shown, scrollerRef, scrollerGeneration, atBottom: viewportAtBottom, loadOlder: loadOlderMessages, loadNewer: loadNewerMessages, window: messageWindow, onError })
  const { pinToBottom } = useTailPinning({ resetKey, messages: listedMessages,
    enabled: !unreadNavigationPending, messageWindow, scrollerRef, listRef, isAtBottomRef,
    isPreservingPosition, prepareForSavedPosition, forgetSavedPosition, returnToLatest: returnToLatestMessages, onError })
  const followTail = !unreadNavigationPending && !messageWindow?.hasNewer && messageWindow?.change !== 'newer'
  // At the conversation's real tail (useFollowingTail's `following`): the bottom of the loaded window is not, while newer is still to load.
  const atTail = viewportAtBottom && !unreadNavigationPending && !messageWindow?.hasNewer && !messageWindow?.loading
  // Rows in the window, none of them drawn, history above: the pager is reading back to drawn rows (@@@underfilled-edge) —
  // the empty list says it is loading, ❌ "no messages yet"; failed, it says so (readBackError) and offers the retry.
  const readingBack = listedMessages.length === 0 && messages.length > 0 && !!messageWindow?.hasOlder && !readBackError
  return { scrollerRef, setScrollerRef, openLocation, revealMessage, unreadNavigationPending, onAtBottomChange, pinToBottom, followTail, atTail, readingBack, readBackError, retryReadBack }
}
