import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  ACCOUNT_REVISION_CURSOR_KEY,
  createAccountRevisionRuntime,
  RESNAPSHOT_AFTER_ROWS,
  REVISION_PAGE_SIZE,
  type AccountRevisionPage,
} from '../../../../apps/desktop/src/lib/account/accountRevisionRuntime'
import { createAccountRevisionCoordinator } from '../../../../apps/desktop/src/lib/account/accountRevisionCoordinator'
import { imSelectors, openImRepository } from '../../../../apps/desktop/src/lib/imRepository'
import { createMemoryLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'

const operation = { revision: '1', event: 'sample', payload: null }

async function openRepository() {
  const repository = await openImRepository('revision-runtime-user', { adapter: createMemoryLocalSyncDb() })
  await repository.transaction(tx => tx.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision: '0' }))
  return repository
}

const selectCursor = imSelectors.syncState(ACCOUNT_REVISION_CURSOR_KEY)

it('coalesces a wake already covered by the in-flight page and publishes after commit', async ({ onTestFinished }) => {
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  const page = Promise.withResolvers<AccountRevisionPage>()
  const syncSince = vi.fn(() => page.promise)
  const unsubscribe = vi.fn()
  let wake: ((head?: string | null) => void) | undefined
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, {
    syncSince,
    head: async () => '1',
    subscribeWake: (_account, onWake) => {
      wake = onWake
      return unsubscribe
    },
    resnapshot: async () => { throw new Error('unexpected account snapshot') },
  })
  onTestFinished(() => runtime.stop())
  const published = vi.fn(() => selectCursor(repository.snapshot()))
  runtime.register(operation.event, () => published)

  runtime.start()
  expect(wake).toBeDefined()
  wake?.('1')
  expect(selectCursor(repository.snapshot())).toEqual({ revision: '0' })
  page.resolve({ operations: [operation], hasMore: false })
  await runtime.whenIdle()

  expect(syncSince).toHaveBeenCalledExactlyOnceWith('0', REVISION_PAGE_SIZE, expect.any(AbortSignal))
  expect(published).toHaveBeenCalledTimes(1)
  expect(published).toHaveReturnedWith({ revision: '1' })
  expect(selectCursor(repository.snapshot())).toEqual({ revision: '1' })
})

it('keeps the retry deadline through news and starts at the first delay on resume', async ({ onTestFinished }) => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  const syncSince = vi.fn<() => Promise<AccountRevisionPage>>().mockRejectedValue(new Error('offline'))
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, {
    syncSince, head: async () => '1', subscribeWake: () => () => {}, resnapshot: vi.fn(),
  })
  onTestFinished(() => runtime.stop())
  const apply = vi.fn()
  runtime.register(operation.event, apply)
  runtime.start()
  await expect(runtime.whenIdle()).rejects.toThrow('offline')
  await vi.advanceTimersByTimeAsync(400)
  for (let head = 1; head <= 20; head++) runtime.wake(String(head))
  runtime.wake()
  await vi.advanceTimersByTimeAsync(599)
  expect(syncSince).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(syncSince).toHaveBeenCalledTimes(2)

  await vi.advanceTimersByTimeAsync(300)
  runtime.resume()
  await expect(runtime.whenIdle()).rejects.toThrow('offline')
  expect(syncSince).toHaveBeenCalledTimes(3)
  syncSince.mockResolvedValue({ operations: [operation], hasMore: false })
  runtime.wake(operation.revision)
  await vi.advanceTimersByTimeAsync(999)
  expect(syncSince).toHaveBeenCalledTimes(3)
  await vi.advanceTimersByTimeAsync(1)
  await runtime.whenIdle()
  runtime.wake(operation.revision)
  await vi.advanceTimersByTimeAsync(30000)
  expect(syncSince).toHaveBeenCalledTimes(4)
  expect(apply).toHaveBeenCalledTimes(1)
  expect(selectCursor(repository.snapshot())).toEqual({ revision: operation.revision })
})

it('stopping during apply scheduling aborts the page and leaves its cursor uncommitted', async ({ onTestFinished }) => {
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  const waiting = Promise.withResolvers<AbortSignal>()
  const resume = Promise.withResolvers<void>()
  const beforeApply = vi.fn((signal: AbortSignal) => {
    waiting.resolve(signal)
    return resume.promise
  })
  const unsubscribe = vi.fn()
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, {
    syncSince: async () => ({ operations: [operation], hasMore: false }),
    head: async () => '1',
    subscribeWake: () => unsubscribe,
    resnapshot: async () => { throw new Error('unexpected account snapshot') },
  }, 100, { beforeRequest: async () => {}, beforeApply })
  const apply = vi.fn()
  runtime.register(operation.event, apply)

  runtime.start()
  const signal = await waiting.promise
  const idle = runtime.whenIdle()
  runtime.stop()
  resume.resolve()
  await idle

  expect(signal.aborted).toBe(true)
  expect(unsubscribe).toHaveBeenCalledTimes(1)
  expect(apply).not.toHaveBeenCalled()
  expect(selectCursor(repository.snapshot())).toEqual({ revision: '0' })
})

// @@@bounded-catch-up — a page source that always has more: `head` rows after the cursor, `limit` a page.
function endlessPages(head: () => number, event = 'sample', payload: unknown = null) {
  return vi.fn(async (cursor: string, limit: number): Promise<AccountRevisionPage> => {
    const first = Number(cursor) + 1
    const last = Math.min(head(), first + limit - 1)
    const operations = Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => ({ revision: String(first + index), event, payload }))
    return { operations, hasMore: last < head() }
  })
}

it('reads the head first and takes the account snapshot instead of paging when it is past the bound', async ({ onTestFinished }) => {
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  let head = 9000
  const syncSince = endlessPages(() => head)
  const resnapshot = vi.fn(async () => {
    await repository.transaction(tx => tx.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision: '9000' }))
    head = 9003 // three more rows land while the snapshot is read; their broadcast wakes the runtime
  })
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, { syncSince, head: async () => String(head), subscribeWake: () => () => {}, resnapshot })
  onTestFinished(() => runtime.stop())
  const applied: string[] = []
  runtime.register('sample', (operation) => { applied.push(operation.revision) })

  runtime.start()
  await runtime.whenIdle()
  expect(resnapshot).toHaveBeenCalledTimes(1)
  expect(syncSince).not.toHaveBeenCalled()

  runtime.wake('9003')
  await runtime.whenIdle()
  expect(syncSince.mock.calls.map(([cursor]) => cursor)).toEqual(['9000'])
  expect(applied).toEqual(['9001', '9002', '9003'])
  expect(selectCursor(repository.snapshot())).toEqual({ revision: '9003' })
})

it('replays page by page while the head is within the bound, and reads nothing when it is covered', async ({ onTestFinished }) => {
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  const syncSince = endlessPages(() => RESNAPSHOT_AFTER_ROWS)
  const head = vi.fn(async () => String(RESNAPSHOT_AFTER_ROWS))
  const resnapshot = vi.fn(async () => {})
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, { syncSince, head, subscribeWake: () => () => {}, resnapshot })
  onTestFinished(() => runtime.stop())
  runtime.register('sample', () => undefined)

  runtime.start()
  await runtime.whenIdle()
  expect(resnapshot).not.toHaveBeenCalled()
  expect(syncSince).toHaveBeenCalledTimes(RESNAPSHOT_AFTER_ROWS / REVISION_PAGE_SIZE)
  expect(selectCursor(repository.snapshot())).toEqual({ revision: String(RESNAPSHOT_AFTER_ROWS) })

  runtime.resume()
  await runtime.whenIdle()
  expect(head).toHaveBeenCalledTimes(2)
  expect(syncSince).toHaveBeenCalledTimes(RESNAPSHOT_AFTER_ROWS / REVISION_PAGE_SIZE)
})

it('takes the account snapshot when the server no longer holds the rows after the cursor', async ({ onTestFinished }) => {
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  const syncSince = vi.fn(async (cursor: string) => {
    if (cursor === '0') throw new Error('revision gap after 0, first available 4000')
    return { operations: [], hasMore: false }
  })
  const resnapshot = vi.fn(async () => {
    await repository.transaction(tx => tx.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision: '5000' }))
  })
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, { syncSince, head: async () => '10', subscribeWake: () => () => {}, resnapshot })
  onTestFinished(() => runtime.stop())

  runtime.start()
  await runtime.whenIdle()

  expect(resnapshot).toHaveBeenCalledTimes(1)
  expect(syncSince.mock.calls.map(([cursor]) => cursor)).toEqual(['0', '5000'])
  expect(selectCursor(repository.snapshot())).toEqual({ revision: '5000' })
})

it('a gap that outlives the snapshot goes to the retry backoff instead of snapshotting again', async ({ onTestFinished }) => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  // The snapshot lands at 4000 but the journal now starts at 4500: every read after it is still a gap.
  const syncSince = vi.fn(async (cursor: string) => { throw new Error(`revision gap after ${cursor}, first available 4500`) })
  let head = '10'
  const resnapshot = vi.fn(async () => {
    await repository.transaction(tx => tx.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision: '4000' }))
    head = '4600'
  })
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, { syncSince, head: async () => head, subscribeWake: () => () => {}, resnapshot })
  onTestFinished(() => runtime.stop())

  runtime.start()
  await expect(runtime.whenIdle()).rejects.toThrow('revision gap after 4000')

  expect(resnapshot).toHaveBeenCalledTimes(1)
  expect(syncSince.mock.calls.map(([cursor]) => cursor)).toEqual(['0', '4000'])

  await vi.advanceTimersByTimeAsync(999)
  expect(syncSince).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1)
  await expect(runtime.whenIdle()).rejects.toThrow('revision gap after 4000')
  // The retry is a new drain: it may answer its first gap with one snapshot, then backs off again.
  expect(resnapshot).toHaveBeenCalledTimes(2)
  expect(syncSince.mock.calls.map(([cursor]) => cursor)).toEqual(['0', '4000', '4000', '4000'])
})

it('a snapshot has every consumer read again once, before the operations that follow it', async ({ onTestFinished }) => {
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  const far = RESNAPSHOT_AFTER_ROWS + 1500 // past the bound: the drain reads the snapshot
  let head = far
  const syncSince = endlessPages(() => head, 'chat_changed', { chat_id: 'c' })
  const coordinator = createAccountRevisionCoordinator(repository.accountId, repository, {
    syncSince,
    head: async () => String(head),
    subscribeWake: () => () => {},
    resnapshot: async () => {
      await repository.transaction(tx => { tx.clear(); tx.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision: String(far) }) })
      head = far + 2
    },
  })
  onTestFinished(() => coordinator.stop())
  const order: string[] = []
  coordinator.subscribe('chat_changed', (operations) => { order.push(...operations.map(operation => `op:${operation.revision}`)) }, () => { order.push('resync') })

  coordinator.start()
  await coordinator.whenIdle()
  coordinator.wake(String(far + 2))
  await coordinator.whenIdle()
  await coordinator.whenIdle()

  expect(order.filter(entry => entry === 'resync')).toHaveLength(1)
  expect(order.slice(order.indexOf('resync'))).toEqual(['resync', `op:${far + 1}`, `op:${far + 2}`])
  expect(repository.snapshot().view.filter(row => row.key.startsWith('account-revision-operation:'))).toEqual([])
})

// Coming back restarts a consumer's backoff too, not only the drain's: a consumer that failed while offline used to sit
// out its 1–30 s delay after the network was back.
it('resume retries a consumer waiting in its backoff at once', async ({ onTestFinished }) => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  let served = false
  const coordinator = createAccountRevisionCoordinator(repository.accountId, repository, {
    syncSince: async () => {
      const operations = served ? [] : [{ revision: '1', event: 'chat_changed', payload: { chat_id: 'c' } }]
      served = true
      return { operations, hasMore: false }
    },
    head: async () => '1',
    subscribeWake: () => () => {},
    resnapshot: vi.fn(),
  })
  onTestFinished(() => coordinator.stop())
  const listener = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined)
  coordinator.subscribe('chat_changed', listener, () => {})

  coordinator.start()
  await coordinator.whenIdle().catch(() => {})
  expect(listener).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(300)
  expect(listener).toHaveBeenCalledTimes(1)

  coordinator.resume()
  await vi.advanceTimersByTimeAsync(0)
  await coordinator.whenIdle()
  expect(listener).toHaveBeenCalledTimes(2)
  expect(repository.snapshot().view.filter(row => row.key.startsWith('account-revision-operation:'))).toEqual([])
})

it('with no cursor yet, the first drain catches up by the whole list once (not again), then replays from its revision', async ({ onTestFinished }) => {
  const repository = await openImRepository('revision-runtime-user', { adapter: createMemoryLocalSyncDb() })
  onTestFinished(() => repository.close())
  const syncSince = endlessPages(() => 7)
  const resnapshot = vi.fn(async (_signal: AbortSignal, _again: boolean) => {
    await repository.transaction(tx => tx.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision: '5' }))
  })
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, { syncSince, head: async () => '7', subscribeWake: () => () => {}, resnapshot })
  onTestFinished(() => runtime.stop())
  runtime.register('sample', () => undefined)

  runtime.start()
  await runtime.whenIdle()
  expect(resnapshot.mock.calls.map(([, again]) => again)).toEqual([false])
  expect(syncSince.mock.calls[0]?.[0]).toBe('5')
})

// Which whole reads have consumers read again: the ones that replaced a replay, never the account's first.
describe('a consumer reads again after a whole read only when operations were skipped', () => {
  const far = RESNAPSHOT_AFTER_ROWS + 1500
  const cases: Array<{ name: string; cursor: string | null; skipped?: Record<string, string>; gap?: boolean; head: number; resyncs: number }> = [
    { name: 'no cursor yet (the first whole read)', cursor: null, head: 7, resyncs: 0 },
    { name: 'far behind the head', cursor: '0', head: far, resyncs: 1 },
    { name: 'the server no longer holds the rows after the cursor', cursor: '0', gap: true, head: 10, resyncs: 1 },
    { name: 'a skipped stretch too long to replay', cursor: String(far), skipped: { chat_changed: '1' }, head: far, resyncs: 1 },
  ]
  it.each(cases)('$name', async ({ cursor, skipped, gap, head, resyncs }) => {
    const repository = await openImRepository('revision-runtime-user', { adapter: createMemoryLocalSyncDb() })
    onTestFinished(() => repository.close())
    await repository.transaction(tx => {
      if (cursor !== null) tx.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision: cursor })
      if (skipped) tx.putSyncState('account-revision-skipped', skipped)
    })
    const pages = endlessPages(() => head, 'chat_changed', { chat_id: 'c' })
    const syncSince = vi.fn(async (from: string, limit: number) => {
      if (gap && from === '0') throw new Error('revision gap after 0, first available 4000')
      return pages(from, limit)
    })
    const resnapshot = vi.fn(async () => {
      await repository.transaction(tx => { tx.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision: String(head) }); tx.putSyncState('account-revision-skipped', {}) })
    })
    const coordinator = createAccountRevisionCoordinator(repository.accountId, repository, { syncSince, head: async () => String(head), subscribeWake: () => () => {}, resnapshot })
    onTestFinished(() => coordinator.stop())
    const resync = vi.fn()
    coordinator.subscribe('chat_changed', () => {}, resync)

    coordinator.start()
    await coordinator.whenIdle()
    await coordinator.whenIdle()

    expect(resnapshot).toHaveBeenCalledTimes(1)
    expect(resync).toHaveBeenCalledTimes(resyncs)
  })
})
