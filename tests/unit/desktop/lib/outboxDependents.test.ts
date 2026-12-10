// @vitest-environment node
// @@@outbox-dependents — a reply to a message that did not go waits for it, shown failed with it. When that message is
// confirmed, however it came to be sent again, what failed only because it could not be reached goes after it. What was
// refused, and what follows a message somebody discarded, stays for the person.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createOutbox, OutboxRejected, type Outbox, type OutboxItem } from '@/lib/outbox/core'

let disk: Map<string, OutboxItem>
let sends: string[]
let boxes: Outbox[]
/** Why each write's next attempts fail; none left = it goes. */
let failures: Record<string, Error[]>
const lost = (times: number) => Array.from({ length: times }, () => new TypeError('network'))
const go = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** The four attempts and their backoff (1 s, 4 s, 15 s) are spent: the write is shown failed. */
const SHOWN_FAILED_MS = 20_100

function open(): Outbox {
  const box = createOutbox({
    storage: {
      list: async () => [...disk.values()].map((item) => structuredClone(item)),
      write: async (_owner, puts, removes) => {
        for (const item of puts) disk.set(item.id, structuredClone(item))
        for (const id of removes) disk.delete(id)
      },
    },
    account: { current: () => 'me', credential: () => 'me', onChange: () => () => {} },
    linkBack: () => () => {}, // the link never goes away here: only the retry clock and the person send again
  })
  box.register({ name: 'message', lane: () => 'room', send: async (item) => {
    sends.push(item.id)
    const failure = failures[item.id]?.shift()
    if (failure) throw failure
    return item.id
  } })
  boxes.push(box)
  return box
}
const state = (box: Outbox, ...ids: string[]) => ids.map((id) => { const item = box.get(id); return item ? `${item.state} ${item.failure?.reason ?? ''}`.trim() : 'sent' })

beforeEach(() => { vi.useFakeTimers(); disk = new Map(); sends = []; boxes = []; failures = {} })
afterEach(() => { for (const box of boxes) box.dispose(); vi.useRealTimers() })

it('goes after the message it follows, when the retry clock got that one through', async () => {
  failures.parent = lost(4)
  const box = open()
  await box.enqueue('message', {}, { id: 'parent' })
  await box.enqueue('message', {}, { id: 'reply', dependsOn: ['parent'] })
  await go(SHOWN_FAILED_MS)
  expect(state(box, 'parent', 'reply')).toEqual(['failed unreachable', 'failed unreachable'])
  await go(1_000)
  expect(sends).toEqual(['parent', 'parent', 'parent', 'parent', 'parent', 'reply'])
  expect([state(box, 'parent', 'reply'), disk.size]).toEqual([['sent', 'sent'], 0])
})

it('goes after the message it follows, when the person sent that one again', async () => {
  failures.parent = lost(4)
  const box = open()
  await box.enqueue('message', {}, { id: 'parent' })
  await box.enqueue('message', {}, { id: 'reply', dependsOn: ['parent'] })
  await go(SHOWN_FAILED_MS)
  await box.retry('parent')
  await go(0)
  expect(sends.slice(4)).toEqual(['parent', 'reply'])
  expect(state(box, 'parent', 'reply')).toEqual(['sent', 'sent'])
})

it('a reply to that reply goes too, in their order', async () => {
  failures.parent = lost(6)
  const box = open()
  await box.enqueue('message', {}, { id: 'parent' })
  await box.enqueue('message', {}, { id: 'reply', dependsOn: ['parent'] })
  await box.enqueue('message', {}, { id: 'reply-2', dependsOn: ['reply'] })
  await go(SHOWN_FAILED_MS)
  expect(state(box, 'parent', 'reply', 'reply-2')).toEqual(Array(3).fill('failed unreachable'))
  await go(60_000)
  expect(sends.slice(6)).toEqual(['parent', 'reply', 'reply-2'])
  expect([state(box, 'parent', 'reply', 'reply-2'), disk.size]).toEqual([['sent', 'sent', 'sent'], 0])
})

it('one that follows two goes once both are confirmed', async () => {
  failures.first = lost(4); failures.second = lost(6)
  const box = open()
  await box.enqueue('message', {}, { id: 'first' })
  await box.enqueue('message', {}, { id: 'second' })
  await box.enqueue('message', {}, { id: 'both', dependsOn: ['first', 'second'] })
  await go(120_000)
  expect(sends.at(-1)).toBe('both')
  expect(sends.filter((id) => id === 'both')).toHaveLength(1)
  expect(state(box, 'first', 'second', 'both')).toEqual(['sent', 'sent', 'sent'])
})

it('the app started again while both were failed: the same', async () => {
  failures.parent = lost(6)
  const before = open()
  await before.enqueue('message', {}, { id: 'parent' })
  await before.enqueue('message', {}, { id: 'reply', dependsOn: ['parent'] })
  await go(SHOWN_FAILED_MS)
  before.dispose()
  const box = open()
  await go(60_000)
  expect(sends.slice(-2)).toEqual(['parent', 'reply'])
  expect([state(box, 'parent', 'reply'), disk.size]).toEqual([['sent', 'sent'], 0])
})

it('what follows a discarded message is not sent', async () => {
  failures.parent = lost(4)
  const box = open()
  await box.enqueue('message', {}, { id: 'parent' })
  await box.enqueue('message', {}, { id: 'reply', dependsOn: ['parent'] })
  await go(SHOWN_FAILED_MS)
  await box.discard('parent')
  box.kick()
  await go(120_000)
  expect(sends).not.toContain('reply')
  expect(state(box, 'reply')).toEqual(['failed dependency'])
})

it('what failed with a refused message waits for the person, also after that one was sent again', async () => {
  failures.parent = [new OutboxRejected('not allowed')]
  const box = open()
  await box.enqueue('message', {}, { id: 'parent' })
  await box.enqueue('message', {}, { id: 'reply', dependsOn: ['parent'] })
  await go(0)
  expect(state(box, 'parent', 'reply')).toEqual(['failed rejected', 'failed rejected'])
  await box.retry('parent')
  await go(120_000)
  expect(sends).toEqual(['parent', 'parent'])
  expect(state(box, 'parent', 'reply')).toEqual(['sent', 'failed rejected'])
  await box.retry('reply')
  await go(0)
  expect(state(box, 'reply')).toEqual(['sent'])
})
