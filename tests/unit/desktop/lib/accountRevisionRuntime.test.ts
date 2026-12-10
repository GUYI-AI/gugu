import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  ACCOUNT_REVISION_CURSOR_KEY,
  createAccountRevisionRuntime,
  REVISION_PAGE_SIZE,
  type AccountRevisionPage,
} from '../../../../apps/desktop/src/lib/account/accountRevisionRuntime'
import { createAccountRevisionCoordinator } from '../../../../apps/desktop/src/lib/account/accountRevisionCoordinator'
import { imSelectors, openImRepository, replaceChatRowsAndIdentities } from '../../../../apps/desktop/src/lib/imRepository'
import { chat } from '../../../support/testHarness'
import { createMemoryLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'

const operation = { revision: '1', event: 'sample', payload: null }

async function openRepository() {
  const repository = await openImRepository('revision-runtime-user', { adapter: createMemoryLocalSyncDb() })
  await repository.transaction(tx => tx.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision: '0' }))
  return repository
}

const selectCursor = imSelectors.syncState(ACCOUNT_REVISION_CURSOR_KEY)

it('coalesces a wake already covered by the in-flight page and hands it to its handler once, in the same transaction as its cursor', async ({ onTestFinished }) => {
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  const page = Promise.withResolvers<AccountRevisionPage>()
  const syncSince = vi.fn(() => page.promise)
  const unsubscribe = vi.fn()
  let wake: ((head?: string | null) => void) | undefined
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, {
    syncSince,
    subscribeWake: (_account, onWake) => {
      wake = onWake
      return unsubscribe
    },
    resnapshot: async () => { throw new Error('unexpected account snapshot') },
  })
  onTestFinished(() => runtime.stop())
  const handled = vi.fn(() => selectCursor(repository.snapshot()))
  runtime.register(operation.event, handled)

  runtime.start()
  expect(wake).toBeDefined()
  wake?.('1')
  expect(selectCursor(repository.snapshot())).toEqual({ revision: '0' })
  page.resolve({ operations: [operation], hasMore: false })
  await runtime.whenIdle()

  expect(syncSince).toHaveBeenCalledExactlyOnceWith('0', REVISION_PAGE_SIZE, expect.any(AbortSignal))
  expect(handled).toHaveBeenCalledTimes(1)
  expect(handled).toHaveReturnedWith({ revision: '0' })
  expect(selectCursor(repository.snapshot())).toEqual({ revision: '1' })
})

it('keeps the retry deadline through news and starts at the first delay on resume', async ({ onTestFinished }) => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  const syncSince = vi.fn<() => Promise<AccountRevisionPage>>().mockRejectedValue(new Error('offline'))
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, {
    syncSince, subscribeWake: () => () => {}, resnapshot: vi.fn(),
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

// @@@page-catch-up — a page source with `head` rows after the cursor, `limit` a page.
function endlessPages(head: () => number, event = 'sample', payload: unknown = null) {
  return vi.fn(async (cursor: string, limit: number): Promise<AccountRevisionPage> => {
    const first = Number(cursor) + 1
    const last = Math.min(head(), first + limit - 1)
    const operations = Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => ({ revision: String(first + index), event, payload }))
    return { operations, hasMore: last < head() }
  })
}

it('however far behind, the log is paged from the cursor: 9000 rows are 18 pages of 500, no whole read', async ({ onTestFinished }) => {
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  const syncSince = endlessPages(() => 9000)
  const resnapshot = vi.fn(async () => {})
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, { syncSince, subscribeWake: () => () => {}, resnapshot })
  onTestFinished(() => runtime.stop())
  const applied: string[] = []
  runtime.register('sample', (operation) => { applied.push(operation.revision) })

  runtime.start()
  await runtime.whenIdle()
  expect(resnapshot).not.toHaveBeenCalled()
  expect(syncSince).toHaveBeenCalledTimes(18)
  expect(syncSince.mock.calls.every(([, limit]) => limit === REVISION_PAGE_SIZE)).toBe(true)
  expect(applied).toHaveLength(9000)
  expect(selectCursor(repository.snapshot())).toEqual({ revision: '9000' })

  // A wake whose head the cursor covers reads nothing; a return with no head asks one page.
  runtime.wake('9000')
  await runtime.whenIdle()
  expect(syncSince).toHaveBeenCalledTimes(18)
  runtime.resume()
  await runtime.whenIdle()
  expect(syncSince).toHaveBeenCalledTimes(19)
  expect(resnapshot).not.toHaveBeenCalled()
})

// The list, its rows and messages come from the chat channels and the list read, not from this log: a log still paging
// (here stuck on its second page) holds nothing of theirs back.
it('while the log is still paging, the list read publishes its rows to the same store', async ({ onTestFinished }) => {
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  const pages = endlessPages(() => 9000)
  const stuck = Promise.withResolvers<AccountRevisionPage>()
  const syncSince = vi.fn((cursor: string, limit: number) => cursor === '0' ? pages(cursor, limit) : stuck.promise)
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, { syncSince, subscribeWake: () => () => {}, resnapshot: vi.fn() })
  onTestFinished(() => runtime.stop())
  runtime.register('sample', () => undefined)

  runtime.start()
  await vi.waitFor(() => expect(syncSince).toHaveBeenCalledTimes(2))
  expect(selectCursor(repository.snapshot())).toEqual({ revision: String(REVISION_PAGE_SIZE) })
  await replaceChatRowsAndIdentities(repository, [chat({ id: 'g-1', kind: 'group', peer_user_id: null })], [])
  expect([...imSelectors.chatRowsById(repository.snapshot()).keys()]).toEqual(['g-1'])
  stuck.resolve({ operations: [], hasMore: false })
  await runtime.whenIdle()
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
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, { syncSince, subscribeWake: () => () => {}, resnapshot })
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
  const resnapshot = vi.fn(async () => {
    await repository.transaction(tx => tx.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision: '4000' }))
  })
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, { syncSince, subscribeWake: () => () => {}, resnapshot })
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
  const far = 9500
  let head = far
  const pages = endlessPages(() => head, 'chat_changed', { chat_id: 'c' })
  // The rows after the cursor are gone from the server: the drain reads the whole list.
  const syncSince = vi.fn(async (cursor: string, limit: number) => {
    if (cursor === '0') throw new Error('revision gap after 0, first available 4000')
    return pages(cursor, limit)
  })
  const coordinator = createAccountRevisionCoordinator(repository.accountId, repository, {
    syncSince,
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
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, { syncSince, subscribeWake: () => () => {}, resnapshot })
  onTestFinished(() => runtime.stop())
  runtime.register('sample', () => undefined)

  runtime.start()
  await runtime.whenIdle()
  expect(resnapshot.mock.calls.map(([, again]) => again)).toEqual([false])
  expect(syncSince.mock.calls[0]?.[0]).toBe('5')
})

// Which whole reads have consumers read again: the ones that replaced a replay, never the account's first.
describe('a consumer reads again after a whole read only when operations were skipped', () => {
  const far = 9500
  const cases: Array<{ name: string; cursor: string | null; skipped?: Record<string, string>; gap?: boolean; head: number; resyncs: number }> = [
    { name: 'no cursor yet (the first whole read)', cursor: null, head: 7, resyncs: 0 },
    { name: 'the server no longer holds the rows after the cursor', cursor: '0', gap: true, head: 10, resyncs: 1 },
    { name: 'a skipped stretch the server no longer holds', cursor: String(far), skipped: { chat_changed: '1' }, gap: true, head: far, resyncs: 1 },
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
    const coordinator = createAccountRevisionCoordinator(repository.accountId, repository, { syncSince, subscribeWake: () => () => {}, resnapshot })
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
