// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { queryClient, replica } from '@/lib/replica'

// gugu-dev#2405: an entry keyed by free text is never asked again; a per-entry keep lets it go while the rest stay.
const pages = replica({
  name: 'test-keep-per-entry',
  scope: 'device',
  read: async (_owner, search: string) => `page for ${search || 'everything'}`,
  keep: (search: string) => (search ? 30_000 : Infinity),
})

afterEach(() => vi.useRealTimers())

it('drops an unshown entry after its own keep and holds the others for the account', async () => {
  vi.useFakeTimers()
  await pages.fetch('')
  await pages.fetch('alpha')
  const cached = (search: string) => queryClient.getQueryCache().find({ queryKey: ['test-keep-per-entry', 'device', search], exact: true }) !== undefined
  expect([cached(''), cached('alpha')]).toEqual([true, true])

  await vi.advanceTimersByTimeAsync(31_000)
  expect([cached(''), cached('alpha')]).toEqual([true, false])
})
