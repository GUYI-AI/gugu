// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'

// A kept entry comes into memory with its model's definition: ❌ one of a model no build defines any more (a renamed
// one stayed for good, expertCatalog and expertCatalog.v2 next to expertCatalog.v3), ❌ one of a lazy model at the
// default keep its definition was not there to give.
afterEach(() => { vi.useRealTimers(); localStorage.clear() })

it('restores a kept entry when its model registers, with that model keep, and leaves a retired model out', async () => {
  const at = Date.now()
  localStorage.setItem('gugu.readModel.v1:device', JSON.stringify({
    retired: { key: ['test-retired-model', 'device'], value: 'old shape', at },
    lazy: { key: ['test-lazy-model', 'device', 'a'], value: 'kept a', at },
  }))
  vi.resetModules()
  const { queryClient, replica } = await import('@/lib/replica')
  const cached = (key: unknown[]) => queryClient.getQueryCache().find({ queryKey: key, exact: true })
  expect(cached(['test-retired-model', 'device'])).toBeUndefined()
  expect(cached(['test-lazy-model', 'device', 'a'])).toBeUndefined()

  vi.useFakeTimers()
  const lazy = replica({
    name: 'test-lazy-model', scope: 'device', keep: 30_000, persist: { maxBytes: 1024, maxEntries: 4 },
    read: async (_device, id: string) => `read ${id}`,
  })
  expect(lazy.peek('a')).toMatchObject({ state: 'value', value: 'kept a', stale: true })
  await vi.advanceTimersByTimeAsync(31_000)
  expect(cached(['test-lazy-model', 'device', 'a'])).toBeUndefined()
  expect(cached(['test-retired-model', 'device'])).toBeUndefined()
})
