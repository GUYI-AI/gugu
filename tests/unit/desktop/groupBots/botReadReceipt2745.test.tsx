// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MemberProfileCardModel } from '@/components/MemberProfileCard'
import { MessageList, type MessageListRowProps } from '@/components/chat/MessageList'
import { useMessageDelivery } from '@/hooks/useMessageDelivery'
import { useReadReceiptPanel } from '@/hooks/useReadReceiptPanel'
import { setLocalePreference } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import { createReactHarness, displayIdentity, message, renderWithAppProviders } from '../../../support/testHarness'

// gugu-dev#2745 A bot reads like any member: the ring and its list say read or unread, with no line under the bubble.
const HOUR = 3_600_000
const profile = (id: string, displayName: string): MemberProfileCardModel => ({ id, displayName, avatar: null, email: null, type: 'agent', role: 'member' })
const memberProfiles = { 'bot-1': profile('bot-1', 'Juice'), 'agent-1': profile('agent-1', 'Planner') }
const noop = () => {}

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  setLocalePreference('en-US')
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  harness = createReactHarness()
})
afterEach(() => { harness.cleanup(); vi.unstubAllGlobals() })

async function draw({ readSeq, hoursAgo = 0, wakes = ['bot-1'], mobile = false, archived = [] }: { readSeq: number; hoursAgo?: number; wakes?: string[]; mobile?: boolean; archived?: string[] }) {
  // The server's answer of who it still waits on: an agent no instance holds, never a bot (no host is asked to deliver to it).
  const sent = message({ id: 'sent', seq: 10, is_mine: true, sender_user_id: 'me', content: 'hello', wakes, waiting_agents: wakes.filter((id) => id !== 'bot-1'),
    delivery_blocks: archived.map((agent_user_id) => ({ agent_user_id, reason: 'agent_archived' as const })),
    created_at: new Date(Date.now() - hoursAgo * HOUR).toISOString() })
  const seqs = { 'bot-1': readSeq, 'agent-1': 0 }
  let receipt: ReturnType<ReturnType<typeof useReadReceiptPanel>['receiptOf']> = null
  function View() {
    const recipientFacts = useMessageDelivery([sent], memberProfiles)
    const panel = useReadReceiptPanel({ chatId: sent.chat_id, messages: [sent], memberReadSeqs: seqs, memberProfiles, recipientFacts })
    receipt = panel.receiptOf('sent')
    const rows = [{ type: 'message' as const, message: sent }]
    const rowProps: MessageListRowProps = {
      rows, messages: [sent], mobile, memberReadSeqs: seqs, recipientFacts, memberProfiles,
      isRoomChat: true, onReaction: noop, onQuote: noop, onForward: noop, onDelete: noop, onVisible: noop,
      selectMode: false, selectedIds: new Set(), onToggleSelect: noop, onEnterSelectMode: undefined,
      flashMessageId: null, readReceiptHandle: panel.readReceiptHandle, memberProfileOpener: undefined,
      onOpenTopic: undefined, topicAnchors: undefined, onOpenTopicAnchor: undefined, agentFloodNoticeMessageId: undefined,
      onAgentFloodUndone: undefined, onOpenFile: undefined, onMentionMember: undefined,
    }
    return <MessageList rows={rows} rowProps={rowProps} readOnly />
  }
  await renderWithAppProviders(harness, <View />, { chat: { identitiesById: {
    'bot-1': displayIdentity('bot-1', { type: 'agent', display_name: 'Juice' }), 'agent-1': displayIdentity('agent-1', { type: 'agent', display_name: 'Planner' }),
  } } })
  return {
    ring: harness.container.querySelector('[data-testid="message-read-receipt"]')?.getAttribute('aria-label'),
    notice: [...harness.container.querySelectorAll('[data-message-delivery-notice] > span')].map((line) => line.textContent),
    readers: receipt!.readers.map((member) => member.displayName),
    unreaders: receipt!.unreaders.map((member) => [member.displayName, member.undelivered]),
  }
}

describe.each([['desktop', false], ['phone', true]] as const)('%s: a message that woke only a bot', (_kind, mobile) => {
  it('not read yet: an unread ring, the bot under unread, no line under the bubble', async () => {
    expect(await draw({ readSeq: 9, mobile })).toEqual({ ring: 'Unread', notice: [], readers: [], unreaders: [['Juice', false]] })
  })
  it('read: a read ring, the bot under read, no line', async () => {
    expect(await draw({ readSeq: 10, mobile })).toEqual({ ring: 'Read', notice: [], readers: ['Juice'], unreaders: [] })
  })
  it('unread for over 24 hours: the same as any unread message', async () => {
    expect(await draw({ readSeq: 9, hoursAgo: 25, mobile })).toEqual({ ring: 'Unread', notice: [], readers: [], unreaders: [['Juice', false]] })
  })
})

it('a bot and an agent count together; only the agent can be undelivered', async () => {
  expect(await draw({ readSeq: 10, wakes: ['bot-1', 'agent-1'] })).toEqual({
    ring: 'Read by 1, unread by 1', notice: ['Planner: instance not running, not delivered'], readers: ['Juice'], unreaders: [['Planner', true]],
  })
})

it('an agent archived after the server recorded the wait is said once, as archived', async () => {
  const drawn = await draw({ readSeq: 9, wakes: ['agent-1'], archived: ['agent-1'] })
  expect(drawn.notice).toEqual(['Planner: archived, not delivered'])
  expect(drawn.unreaders).toEqual([['Planner', false]])
})
