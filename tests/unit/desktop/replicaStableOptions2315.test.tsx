// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNode, createReactHarness } from '../../support/testHarness'
import { queryClient, replica, useReplica, useReplicas, useReplicaFetching } from '@/lib/replica'

/**
 * gugu-dev#2315: a reader's redraw is not a change of its entry. react-query compares a reader's options shallowly on
 * every render and notifies the whole cache when they differ, so readers must keep one options object per entry; a
 * new key or a new value still reaches them.
 */
let harness: ReturnType<typeof createReactHarness>
let optionUpdates: string[] = []
let restore: () => void
beforeEach(() => {
  harness = createReactHarness()
  const cache = queryClient.getQueryCache()
  const notify = cache.notify.bind(cache)
  cache.notify = (event) => {
    if (event.type === 'observerOptionsUpdated') optionUpdates.push(JSON.stringify(event.query.queryKey))
    notify(event)
  }
  restore = () => { cache.notify = notify }
  optionUpdates = []
})
afterEach(() => { harness.cleanup(); restore() })
const settled = async (check: () => void) => vi.waitFor(async () => { await act(async () => {}); check() })

const read = vi.fn(async (_device: string, name: string) => `value of ${name}`)
// Function-valued fields are the ones a new closure per render would change.
const model = replica({
  name: 'stable-options-2315', scope: 'device', read, retry: (failures: number) => failures < 1,
  refreshEvery: () => false as const, networkMode: () => 'always' as const,
})

function Reader({ name, tick }: { name: string; tick: number }) {
  const reading = useReplica(model, [name])
  return createNode('span', { 'data-tick': tick }, reading.state === 'value' ? String(reading.value) : reading.state)
}

function Rows({ names, tick }: { names: string[]; tick: number }) {
  const readings = useReplicas(model, names.map((name) => [name] as [string]))
  return createNode('span', { 'data-tick': tick }, readings.map((r) => (r.state === 'value' ? String(r.value) : r.state)).join(','))
}

describe('replica readers keep their options while their entry is the same (gugu-dev#2315)', () => {
  it('a redraw does not notify the cache; a new key and a new value still arrive', async () => {
    await harness.render(createNode(Reader, { name: 'a', tick: 0 }))
    await settled(() => expect(harness.container.textContent).toBe('value of a'))
    optionUpdates = []
    for (const tick of [1, 2, 3]) await harness.render(createNode(Reader, { name: 'a', tick }))
    await act(async () => {})
    expect(optionUpdates, 'three redraws of the same entry').toEqual([])

    await harness.render(createNode(Reader, { name: 'b', tick: 4 }))
    await settled(() => expect(harness.container.textContent).toBe('value of b'))

    await act(async () => model.at('b').set('changed b'))
    await settled(() => expect(harness.container.textContent).toBe('changed b'))
  })

  it('rows read with useReplicas keep theirs too', async () => {
    await harness.render(createNode(Rows, { names: ['a', 'c'], tick: 0 }))
    await settled(() => expect(harness.container.textContent).toBe('value of a,value of c'))
    optionUpdates = []
    for (const tick of [1, 2]) await harness.render(createNode(Rows, { names: ['a', 'c'], tick }))
    await act(async () => {})
    expect(optionUpdates).toEqual([])
    await harness.render(createNode(Rows, { names: ['a', 'd'], tick: 3 }))
    await settled(() => expect(harness.container.textContent).toBe('value of a,value of d'))
  })
})

it('does not subscribe rows with no subject and starts observing when one becomes available', async () => {
  function Cell({ name }: { name: string | null }) {
    const reading = useReplica(model, name === null ? null : [name])
    return createNode('span', {}, reading.state === 'value' ? reading.value : reading.state)
  }
  await harness.render(createNode(Cell, { name: null }))
  expect(harness.container.textContent).toBe('unknown')
  const inactive = () => queryClient.getQueryCache().find({ queryKey: ['read-model:idle'] })?.getObserversCount() ?? 0
  expect(inactive()).toBe(0)
  await harness.render(createNode(Cell, { name: 'owner' }))
  await settled(() => expect(harness.container.textContent).toBe('value of owner'))
  await act(async () => model.set(['owner'], 'fresh'))
  await settled(() => expect(harness.container.textContent).toBe('fresh'))
  await harness.render(createNode(Cell, { name: null }))
  expect(inactive()).toBe(0)
})

it('keeps partial fetching matches live without rescanning the cache for unrelated writes', async () => {
  const pending = Promise.withResolvers<string>()
  const source = replica({ name: 'pending-mask', scope: 'device', read: (_owner: string, _room: string, _id: number) => pending.promise })
  function Pending() {
    const exact = useReplicaFetching(source, ['room', 2])
    const partial = useReplicaFetching(source, ['room'])
    const other = useReplicaFetching(source, [undefined, 3])
    const none = useReplicaFetching(source, null)
    return createNode('span', {}, [exact, partial, other, none].map(Number).join(''))
  }
  await harness.render(createNode(Pending))
  const cache = queryClient.getQueryCache()
  const searches = vi.spyOn(cache, 'findAll')
  try {
    const result = source.fetch('room', 2)
    await settled(() => expect(harness.container.textContent).toBe('1100'))
    searches.mockClear()
    await act(async () => { model.set(['unrelated'], 'changed') })
    await act(async () => { await new Promise<void>(resolve => setTimeout(resolve, 0)) })
    expect(searches.mock.calls.filter(([filters]) => filters?.queryKey?.[0] === source.name)).toHaveLength(0)
    pending.resolve('finished')
    await result
    await settled(() => expect(harness.container.textContent).toBe('0000'))
  } finally {
    pending.resolve('finished')
    searches.mockRestore()
  }
})
