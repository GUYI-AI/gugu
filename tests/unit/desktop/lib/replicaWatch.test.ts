// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { queryClient, replica } from '@/lib/replica'

it('revalidates a feed as a group, including its unobserved pages, without searching once per page', async () => {
  const stop = vi.fn()
  const start = vi.fn(() => stop)
  const read = vi.fn(async (_owner: string, room: string, page: number) => room + page)
  const model = replica({
    name: 'watched-pages', scope: 'device', fresh: Infinity, read,
    watch: { group: (room: string) => room, start },
  })
  const pages = Array.from({ length: 64 }, (_, i) => i)
  for (const page of pages) model.set(['visible', page], 'kept')
  model.set(['other', 0], 'other')
  const cache = queryClient.getQueryCache()
  const searches = vi.spyOn(cache, 'findAll')
  const release = model.hold('visible', 0)
  try {
    const visits = searches.mock.calls.filter(([filters]) => filters?.queryKey?.[0] === model.name)
    expect(visits.length).toBeLessThanOrEqual(2)
    await vi.waitFor(() => expect(model.peekValue('visible', 0)).toBe('visible0'))
    expect(read).toHaveBeenCalledTimes(1)
    expect(start).toHaveBeenCalledTimes(1)
    expect(queryClient.getQueryState(model.key('other', 0)!)?.isInvalidated).toBe(false)
    for (const page of pages.slice(1)) {
      expect(queryClient.getQueryState(model.key('visible', page)!)?.isInvalidated).toBe(true)
    }
  } finally {
    searches.mockRestore()
    release()
    queryClient.removeQueries({ queryKey: [model.name] })
  }
  expect(stop).toHaveBeenCalledTimes(1)
})
