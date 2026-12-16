// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { queryClient, replica } from '@/lib/replica'

// What the replica keeps per entry goes when the entry goes: a model keyed per opening (openingCalls) makes a new entry
// every time a conversation opens, and a row left behind for each was one more per opening for the life of the app.
const openings = replica({
  name: 'test-entry-rows',
  scope: 'device',
  read: async (_owner, opening: number) => `opening ${opening}`,
  keep: 30_000,
})

afterEach(() => vi.useRealTimers())

it("keeps an entry's retry while the entry lives and lets it go with the entry", async () => {
  vi.useFakeTimers()
  await openings.fetch(1)
  const reading = openings.peek(1)
  const first = reading.state === 'value' ? reading.retry : undefined
  expect(first).toBeTypeOf('function')
  const again = openings.peek(1)
  expect(again.state === 'value' && again.retry).toBe(first)

  await vi.advanceTimersByTimeAsync(31_000)
  expect(queryClient.getQueryCache().find({ queryKey: ['test-entry-rows', 'device', 1], exact: true })).toBeUndefined()

  await openings.fetch(1)
  const later = openings.peek(1)
  expect(later.state).toBe('value')
  expect(later.state === 'value' && later.retry).not.toBe(first)
})
