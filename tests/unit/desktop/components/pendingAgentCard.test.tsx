// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { createNode, createReactHarness } from '../../../support/testHarness'
import { useChatRows } from '../../../../apps/desktop/src/components/chat/chatRows'
import { addPendingAgentCard, agentCardBirth, removePendingAgentCard, usePendingAgentCards } from '../../../../apps/desktop/src/lib/messages/pendingAgentCardBridge'

let h: ReturnType<typeof createReactHarness>
afterEach(() => { h?.cleanup(); removePendingAgentCard('card-1') })

const seen: { ids: string[]; pending: boolean[] }[] = []
function Rows({ messages }: { messages: MessageItem[] }) {
  const pending = usePendingAgentCards('group-1')
  const { rows } = useChatRows(messages, pending, 'me')
  seen.push({ ids: rows.map((row) => row.message.id), pending: rows.map((row) => !!row.message.local_agent_card) })
  return null
}
const hostCard = { id: 'card-1', chat_id: 'group-1', sender_user_id: 'me', to_user_ids: [], seq: 7, content: '{}', content_type: 'card', reply_to_message_id: null, retracted_at: null, created_at: '2026-12-06T01:00:00Z', is_mine: true, delivered: true, delivery_status: null } as MessageItem

// @@@pending-agent-card - the new-agent card is in its place from the send (owner 12-06), as the row the host will write: the
// same id, so the host's row takes it over without a second card; and only this device's sends play their arrival.
it('a sent new-agent card is a row of its chat until the host writes that row, which takes it over', async () => {
  h = createReactHarness()
  await h.render(createNode(Rows, { messages: [] }))
  expect(seen.at(-1)).toEqual({ ids: [], pending: [] })

  await act(async () => { addPendingAgentCard({ id: 'card-1', chatId: 'group-1', sessionId: 'session-1', text: 'find three tea houses', createdAt: '2026-12-06T01:00:00Z' }) })
  expect(seen.at(-1)).toEqual({ ids: ['card-1'], pending: [true] })
  expect(agentCardBirth('card-1')).toEqual(expect.any(Number))
  expect(agentCardBirth('session-1')).toEqual(agentCardBirth('card-1'))
  expect(agentCardBirth('someone-elses-card')).toBeNull()

  await h.render(createNode(Rows, { messages: [hostCard] }))
  expect(seen.at(-1)).toEqual({ ids: ['card-1'], pending: [false] })
  // The host's row is the card now: the pending one is gone from the bridge too.
  await act(async () => {})
  await h.render(createNode(Rows, { messages: [] }))
  expect(seen.at(-1)).toEqual({ ids: [], pending: [] })
})

it('a card whose creating failed is taken back and is not drawn', async () => {
  h = createReactHarness()
  await act(async () => { addPendingAgentCard({ id: 'card-1', chatId: 'group-1', sessionId: 'session-1', text: 'x', createdAt: '2026-12-06T01:00:00Z' }) })
  await h.render(createNode(Rows, { messages: [] }))
  expect(seen.at(-1)?.ids).toEqual(['card-1'])
  await act(async () => { removePendingAgentCard('card-1') })
  expect(seen.at(-1)?.ids).toEqual([])
})
