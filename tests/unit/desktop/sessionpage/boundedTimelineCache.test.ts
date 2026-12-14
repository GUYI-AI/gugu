// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { beforeEach, expect, it, vi } from 'vitest'
import { emptyAgentWatchTimeline } from '@/components/session-watch/agent-watch-store'
import { forgetInMemoryTimelines, hydrateCachedTimeline, writeCachedTimeline } from '@/components/session-watch/timeline-cache'
import { getAgentWatchStore, TIMELINE_ENTRY_BYTES, TIMELINE_INDEX_KEY } from '@renderer/lib/remote-sessions/local-store'

const key = { deviceId: 'device', sessionId: 'session' }
const physicalKey = 'bounded:device:session'
const encoder = new TextEncoder()
const makeTurns = (n: number, text = '字'.repeat(1024)) => Array.from({ length: n }, (_, i) => ({ id: String(i), text }))
const makeTimeline = (turns: ReturnType<typeof makeTurns>): ReturnType<typeof emptyAgentWatchTimeline> => ({
  ...emptyAgentWatchTimeline(), cursor: { epoch: 'test', seq: 20 },
  turns: turns as unknown as ReturnType<typeof emptyAgentWatchTimeline>['turns']
})

beforeEach(async () => {
  forgetInMemoryTimelines()
  await (await getAgentWatchStore()).clear()
})

it('bounds UTF-8 bytes of the entire row, preserves the newest suffix and keeps its cursor', async () => {
  const store = await getAgentWatchStore()
  const turns = makeTurns(2000)
  writeCachedTimeline(key, makeTimeline(turns))
  const tail = turns.map((turn) => ({ ...turn }))
  turns.at(-1)!.text = '字'.repeat(TIMELINE_ENTRY_BYTES)
  await vi.waitFor(async () => expect(await store.read('timeline', physicalKey)).not.toBeNull())
  const row = await store.read('timeline', physicalKey)
  expect(encoder.encode(JSON.stringify(row)).byteLength).toBeLessThanOrEqual(TIMELINE_ENTRY_BYTES)
  forgetInMemoryTimelines()
  const read = await hydrateCachedTimeline(key)
  expect(read?.hasOlder).toBe(true)
  expect(read?.turns.length).toBeLessThan(turns.length)
  expect(read?.turns).toEqual(tail.slice(-(read?.turns.length ?? 0)))
  expect(read?.cursor).toEqual({ epoch: 'test', seq: 20 })
})

it('rejects a whole oversized entry including metadata, invalidates old cache and ignores the legacy row', async () => {
  const store = await getAgentWatchStore()
  await store.put('timeline', { ...makeTimeline(makeTurns(1)), key: 'device:session', savedAt: 1 })
  writeCachedTimeline(key, makeTimeline(makeTurns(1)))
  await vi.waitFor(async () => expect(await store.read('timeline', physicalKey)).not.toBeNull())

  const huge = '字'.repeat(TIMELINE_ENTRY_BYTES / 2)
  const timeline = { ...makeTimeline(makeTurns(1)), settlements: { huge } } as unknown as ReturnType<typeof makeTimeline>
  writeCachedTimeline(key, timeline)
  expect(await hydrateCachedTimeline(key)).toBeNull()
  await vi.waitFor(async () => expect(await store.read('timeline', physicalKey)).toBeNull())
  expect((await store.read('meta', TIMELINE_INDEX_KEY))?.items).toEqual([])
  forgetInMemoryTimelines()
  expect(await hydrateCachedTimeline(key)).toBeNull()
  expect(await store.read('timeline', 'device:session')).not.toBeNull()

  writeCachedTimeline(key, makeTimeline(makeTurns(1, huge)))
  expect(await hydrateCachedTimeline(key)).toBeNull()
})

it('can cache a valid empty timeline but not an oversized queued prompt on an empty timeline', async () => {
  const store = await getAgentWatchStore()
  const timeline = makeTimeline([])
  writeCachedTimeline(key, timeline)
  await vi.waitFor(async () => expect((await store.read('timeline', physicalKey))?.turns).toEqual([]))
  forgetInMemoryTimelines()
  expect((await hydrateCachedTimeline(key))?.turns).toEqual([])
  const queuedPrompts = [{ text: '字'.repeat(TIMELINE_ENTRY_BYTES / 2) }] as unknown as typeof timeline.queuedPrompts
  writeCachedTimeline(key, { ...timeline, queuedPrompts })
  await vi.waitFor(async () => expect(await store.read('timeline', physicalKey)).toBeNull())
  expect(await hydrateCachedTimeline(key)).toBeNull()
})

it('does not keep an empty snapshot that has older data but no page anchor', async () => {
  const store = await getAgentWatchStore()
  writeCachedTimeline(key, makeTimeline(makeTurns(1)))
  await vi.waitFor(async () => expect(await store.read('timeline', physicalKey)).not.toBeNull())
  writeCachedTimeline(key, { ...makeTimeline([]), hasOlder: true })
  expect(await hydrateCachedTimeline(key)).toBeNull()
  await vi.waitFor(async () => expect(await store.read('timeline', physicalKey)).toBeNull())
})

it('serializes concurrent directory changes and rejects a delayed update against a newer row', async () => {
  const store = await getAgentWatchStore()
  const put = (key: string, at: number) => store.writeTimeline({ key, savedAt: at, row: { key, savedAt: at, bytes: 100 } })
  await Promise.all([put('bounded:a', 1), put('bounded:b', 2)])
  expect((await store.read('meta', TIMELINE_INDEX_KEY))?.items).toEqual([
    { key: 'bounded:b', savedAt: 2, bytes: 100 }, { key: 'bounded:a', savedAt: 1, bytes: 100 }
  ])
  await put('bounded:a', 3)
  await store.writeTimeline({ key: 'bounded:a', savedAt: 2, row: null })
  expect((await store.read('timeline', 'bounded:a'))?.savedAt).toBe(3)
  await Promise.all([put('bounded:c', 4), store.clear()])
  expect(await store.readAll('timeline')).toEqual([])
  expect(await store.read('meta', TIMELINE_INDEX_KEY)).toBeNull()
})
