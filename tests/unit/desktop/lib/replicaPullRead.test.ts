// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { queryClient, refreshShown, replica } from '@/lib/replica'

it('a pull that stops waiting for a read that never answers leaves nothing watching the cache', async () => {
  const model = replica({ name: 'pull-never-answers', scope: 'device', read: () => new Promise<string>(() => {}) })
  const release = model.hold()
  const watching = () => queryClient.getQueryCache()['listeners'].size
  const before = watching()
  try {
    await expect(refreshShown(20)).rejects.toThrow()
    await expect(refreshShown(20)).rejects.toThrow()
    expect(watching()).toBe(before)
  } finally {
    release()
    queryClient.removeQueries({ queryKey: [model.name] })
  }
})
