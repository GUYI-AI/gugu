import { expect, it } from 'vitest'
import { deliveryWaits, turnFailureMarker } from '../../../packages/core/src/shared/ui/systemNotice'

type Line = Parameters<typeof deliveryWaits>[0][number]

function line(id: string, seq: number, overrides: Partial<Line> = {}): Line {
  return { id, seq, content_type: 'text', is_mine: true, retracted_at: null, thread_root_id: null, sender_user_id: 'owner', ...overrides }
}

function notice(id: string, seq: number, reason: Parameters<typeof turnFailureMarker>[1], thread: string | null = null): Line {
  return line(id, seq, {
    content_type: 'system', is_mine: false, thread_root_id: thread,
    sender_user_id: 'agent', client_message_id: turnFailureMarker(id, reason),
  })
}

it('uses the latest notice per thread even when incoming rows are out of order', () => {
  const main = line('main', 3)
  const reply = line('reply', 4, { thread_root_id: 'topic' })
  const messages = [main, reply, notice('new-main', 12, 'notAdmitted'),
    notice('old-main', 9, 'undelivered'), notice('topic-wait', 10, 'undelivered', 'topic')]
  const wakes = new Map([main, reply].map(row => [row.id, new Set(['agent'])]))

  expect([...deliveryWaits(messages, {}, wakes, new Set())]).toEqual([
    ['reply', { wait: 'undelivered', undeliveredTo: ['agent'] }],
  ])
})

it('keeps waits only for unread, unblocked messages in the affected line', () => {
  const messages = [
    line('watermark', 1),
    line('read', 2, { readers: ['agent'] }),
    line('blocked', 3, { delivery_blocks: [{ agent_user_id: 'agent', reason: 'agent_archived' }] }),
    line('before', 4),
    notice('waiting', 5, 'undelivered'),
    line('after', 6),
    line('other-thread', 7, { thread_root_id: 'topic' }),
  ]
  const wakes = new Map(messages.map(row => [row.id, new Set(['agent'])]))
  const held = { wait: 'undelivered', undeliveredTo: ['agent'] }

  expect([...deliveryWaits(messages, { agent: 1 }, wakes, new Set())]).toEqual([['before', held], ['after', held]])
  expect([...deliveryWaits(messages, { agent: 4 }, wakes, new Set())]).toEqual([])
    expect([...deliveryWaits(messages, { agent: 1 }, wakes, new Set(['agent']))]).toEqual([])
})
