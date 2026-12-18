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

// A reread begun before its entry went, landing after the entry came back and was written again (P2-6's counterexample):
// counted per entry, the new write was 1 again, the count the read began with, and the old read overwrote it.
let release: ((value: string) => void) | null = null
let collideReads = 0
const collide = replica({
  name: 'test-entry-rows-collide',
  scope: 'device',
  keep: 1_000,
  read: async (_owner, _id: number) => {
    collideReads += 1
    return collideReads === 1 ? new Promise<string>((resolve) => { release = resolve }) : 'fresh-read'
  },
})

it('a reread begun before its entry went does not overwrite a write made after the entry came back', async () => {
  vi.useFakeTimers()
  collide.set([1], 'write-1')
  // Nobody shows it: the reread reads through the cache's own read, which hangs.
  const pending = collide.reread(1)
  await vi.advanceTimersByTimeAsync(1_500)
  expect(queryClient.getQueryCache().find({ queryKey: ['test-entry-rows-collide', 'device', 1], exact: true })).toBeUndefined()
  collide.set([1], 'write-2')
  release!('stale-read')
  await pending
  expect(collide.peekValue(1)).toBe('write-2')
})
