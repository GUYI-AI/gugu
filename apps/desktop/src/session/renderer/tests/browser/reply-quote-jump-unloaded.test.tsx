/**
 * Pressing a reply's quote line goes to the quoted message even when it is not in the loaded part of the conversation:
 * the conversation loads the history around it, shows it and flashes it (useSourceMessageReveal → revealMessage →
 * loadMessageAnchor), the same path a message link takes. Rendered with the real MessageList and scroll memory.
 */
import { createElement, useRef, useState, useSyncExternalStore } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { MessageList, type ChatListRowItem, type MessageListRowProps } from '@/components/chat/MessageList'
import { useConversationScrollMemory } from '@/components/chat/useConversationScrollMemory'
import { useFollowingTail, useTailPinning } from '@/components/chat/useFollowingTail'
import { useSourceMessageReveal } from '@/hooks/useSourceMessageReveal'
import { ChatHistoryWindow } from '@/store/chatHistoryWindow'
import type { FlowListHandle } from '@/lib/flowList'
import { createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }))
vi.mock('@/hooks/useAgentHarnessIdentity', () => ({ useAgentHarnessIdentity: () => 'codex' }))

let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => harness?.cleanup())

const noop = () => {}
const all = Array.from({ length: 60 }, (_, i) => message({
  id: `m-${i + 1}`, seq: i + 1, chat_id: 'c', sender_user_id: 'sender', created_at: '2026-11-10T08:00:00Z',
  content: `Message ${i + 1}. ${'A long conversation. '.repeat(i % 5 + 1)}`,
  ...(i === 59 ? { reply_to_message_id: 'm-3', reply_to_sender_user_id: 'sender', reply_to_content: 'Message 3. The early one.' } : {}),
}))

it('pressing the quote of a message not loaded loads the history around it, shows it and flashes it', async () => {
  await page.viewport(1100, 760)
  harness = createReactHarness()
  const history = new ChatHistoryWindow('reader')
  history.reset('c', all.slice(40))
  const anchors: string[] = [], flashes: string[] = [], missing = vi.fn()
  const scroller = () => harness!.container.querySelector<HTMLElement>('[data-testid="chat-message-list"]')!
  function Conversation() {
    const window = useSyncExternalStore(history.subscribe, history.getSnapshot)
    const messages = window.messages
    const rows: ChatListRowItem[] = messages.map((row) => ({ type: 'message', message: row }))
    const listRef = useRef<FlowListHandle | null>(null), isAtBottomRef = useRef(true)
    const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const [flashMessageId, setFlashMessageId] = useState<string | null>(null)
    const setFollowingTail = (following: boolean | undefined) => { if (following !== undefined) history.setFollowingTail(following) }
    // What the store does for a message outside the loaded part: load the page of history around it.
    const loadMessageAnchor = async (id: string) => { anchors.push(id); history.reset('c', all.slice(0, 20)) }
    const memory = useConversationScrollMemory({ listRef, chatId: 'c', viewportKey: 'primary', activationKey: 'c', enabled: true,
      messageIds: messages.map((row) => row.id), isAtBottomRef, setFollowingTail, loadMessageAnchor })
    const resetKey = `c#${window.viewVersion}`
    const { onAtBottomChange } = useFollowingTail({ resetKey, unreadNavigationPending: false, hasNewer: window.hasNewer,
      loading: !!window.loading, isPreservingPosition: memory.isPreservingPosition, isAtBottomRef, setFollowingTail })
    useTailPinning({ resetKey, messages, enabled: true, messageWindow: window,
      scrollerRef: memory.scrollerRef, listRef, isAtBottomRef, isPreservingPosition: memory.isPreservingPosition,
      prepareForSavedPosition: memory.prepareForSavedPosition, forgetSavedPosition: memory.forgetSavedPosition, returnToLatest: async () => {}, onError: noop })
    const showMessage = useSourceMessageReveal({ activeChatId: 'c', viewportKey: 'primary', revealMessage: memory.revealMessage, flashTimerRef, onMissing: missing,
      setFlashMessageId: (id) => { if (id) flashes.push(id); setFlashMessageId(id) } })
    const rowProps: MessageListRowProps = { rows, messages, mobile: false, memberReadSeqs: {}, deliveryWaits: new Map(), recipientFacts: { agentIds: new Set(), wakes: new Map() },
      memberProfiles: { sender: { id: 'sender', displayName: 'Sender', type: 'human' } } as unknown as MessageListRowProps['memberProfiles'],
      isRoomChat: true, onReaction: noop, onQuote: noop, onForward: noop, onDelete: noop, onVisible: noop, selectMode: false,
      selectedIds: new Set(), onToggleSelect: noop, onEnterSelectMode: noop, flashMessageId, onShowMessage: showMessage,
      readReceiptHandle: undefined, memberProfileOpener: undefined, onOpenTopic: undefined, topicAnchors: undefined, onOpenTopicAnchor: undefined,
      agentFloodNoticeMessageId: undefined, onAgentFloodUndone: undefined, onOpenFile: undefined, onMentionMember: undefined }
    return <div style={{ height: 560, width: '100%', display: 'flex', flexDirection: 'column' }}>
      <MessageList rows={rows} rowProps={rowProps} resetKey={resetKey} listRef={listRef} scrollerRef={memory.setScrollerRef}
        initialTopMostItemIndex={memory.openLocation()} followTail={!window.hasNewer} onAtBottomChange={onAtBottomChange} />
    </div>
  }
  await renderWithAppProviders(harness, createElement(Conversation))
  await until('the reply and its quote line are on screen', () => !!scroller()?.querySelector('[data-msg-id="m-60"] [data-testid="message-reply-quote"] button'))
  expect(scroller().querySelector('[data-msg-id="m-3"]'), 'the quoted message is not loaded yet').toBeNull()

  scroller().querySelector<HTMLButtonElement>('[data-msg-id="m-60"] [data-testid="message-reply-quote"] button')!.click()
  await until('the quoted message flashes', () => flashes.includes('m-3'))
  expect(anchors).toEqual(['m-3'])
  const row = scroller().querySelector<HTMLElement>('[data-msg-id="m-3"]')!, bounds = scroller().getBoundingClientRect(), rect = row.getBoundingClientRect()
  expect(rect.bottom > bounds.top && rect.top < bounds.bottom, 'and it is on screen').toBe(true)
  expect(missing).not.toHaveBeenCalled()
})
