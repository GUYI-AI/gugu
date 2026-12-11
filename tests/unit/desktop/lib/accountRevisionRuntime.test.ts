import { expect, it, vi } from 'vitest'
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

it('coalesces a wake already covered by the in-flight page and hands it to its handler once, before its cursor moves', async ({ onTestFinished }) => {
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
    readWhole: async () => '0',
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
    syncSince, subscribeWake: () => () => {}, readWhole: async () => '0',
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
    readWhole: async () => '0',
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

/** A page source with `head` rows after the cursor, `limit` a page. */
function pagesUpTo(head: () => number, event = 'sample', payload: unknown = null) {
  return vi.fn(async (cursor: string, limit: number): Promise<AccountRevisionPage> => {
    const first = Number(cursor) + 1
    const last = Math.min(head(), first + limit - 1)
    const operations = Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => ({ revision: String(first + index), event, payload }))
    return { operations, hasMore: last < head() }
  })
}

// @@@catch-up-once — the cost of catching up does not grow with what happened meanwhile. Paging a long gap from the cursor
// (ced30e57a, 2026-12-09) downloaded every message of it: 5.4 MB for 3,000.
it('a log 9000 rows ahead is not paged through: its first page is dropped and the cursor jumps to the whole list read', async ({ onTestFinished }) => {
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  let head = 0
  const syncSince = pagesUpTo(() => head)
  const readWhole = vi.fn(async (_signal: AbortSignal, _again: boolean) => String(head))
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, { syncSince, subscribeWake: () => () => {}, readWhole })
  onTestFinished(() => runtime.stop())
  const applied: string[] = []
  runtime.register('sample', (operation) => { applied.push(operation.revision) })
  runtime.start()
  await runtime.whenIdle()
  expect([syncSince.mock.calls.length, readWhole.mock.calls.map(([, again]) => again)]).toEqual([1, [false]])

  head = 9000
  runtime.wake('9000')
  await runtime.whenIdle()
  expect(syncSince).toHaveBeenCalledTimes(2)
  expect(readWhole.mock.calls.map(([, again]) => again)).toEqual([false, true])
  expect(applied).toEqual([])
  expect(selectCursor(repository.snapshot())).toEqual({ revision: '9000' })

  // A wake whose head the cursor covers reads nothing; the channel standing again asks one page.
  runtime.wake('9000')
  await runtime.whenIdle()
  expect(syncSince).toHaveBeenCalledTimes(2)
  runtime.resume()
  await runtime.whenIdle()
  expect([syncSince.mock.calls.length, readWhole.mock.calls.length]).toEqual([3, 2])
})

it('coming back jumps to the whole read without asking the log for a page, and two returns in a row are one read', async ({ onTestFinished }) => {
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  let head = 0
  const syncSince = pagesUpTo(() => head)
  const answer = Promise.withResolvers<string>()
  const readWhole = vi.fn(async (_signal: AbortSignal, again: boolean) => again ? answer.promise : '0')
  const onJump = vi.fn()
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, { syncSince, subscribeWake: () => () => {}, readWhole }, undefined, undefined, onJump)
  onTestFinished(() => runtime.stop())
  const applied: string[] = []
  runtime.register('sample', (operation) => { applied.push(operation.revision) })
  runtime.start()
  await runtime.whenIdle()
  syncSince.mockClear()
  readWhole.mockClear()
  expect(onJump, 'the whole read is as of the cursor: nothing was jumped over').not.toHaveBeenCalled()

  head = 3002
  runtime.back()
  runtime.back()
  runtime.wake('3002') // two operations after the whole read was taken, said while it is on its way
  answer.resolve('3000')
  await runtime.whenIdle()
  expect(readWhole).toHaveBeenCalledTimes(1)
  expect(onJump).toHaveBeenCalledTimes(1)
  expect(syncSince.mock.calls.map(([cursor]) => cursor)).toEqual(['3000'])
  expect(applied).toEqual(['3001', '3002'])
  expect(selectCursor(repository.snapshot())).toEqual({ revision: '3002' })
})

it('a return while a page is on its way: the page keeps what it brought, then the cursor jumps, never back', async ({ onTestFinished }) => {
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  const page = Promise.withResolvers<AccountRevisionPage>()
  const syncSince = vi.fn((_cursor: string) => page.promise)
  const readWhole = vi.fn(async (_signal: AbortSignal, again: boolean) => again ? '40' : '0')
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, { syncSince, subscribeWake: () => () => {}, readWhole })
  onTestFinished(() => runtime.stop())
  const applied = vi.fn()
  runtime.register('sample', applied)
  runtime.start()
  await vi.waitFor(() => expect(syncSince).toHaveBeenCalledTimes(1))
  runtime.back()
  page.resolve({ operations: [operation], hasMore: false })
  await runtime.whenIdle()
  expect(applied).toHaveBeenCalledTimes(1)
  expect(readWhole).toHaveBeenCalledTimes(2)
  expect(selectCursor(repository.snapshot())).toEqual({ revision: '40' })
})

// The list, its rows and messages come from the chat channels and the list read, not from this log: a log still reading
// (here stuck on its page) holds nothing of theirs back.
it('while the log is still reading, the list read publishes its rows to the same store', async ({ onTestFinished }) => {
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  const stuck = Promise.withResolvers<AccountRevisionPage>()
  const syncSince = vi.fn(() => stuck.promise)
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, { syncSince, subscribeWake: () => () => {}, readWhole: async () => '0' })
  onTestFinished(() => runtime.stop())

  runtime.start()
  await vi.waitFor(() => expect(syncSince).toHaveBeenCalledTimes(1))
  await replaceChatRowsAndIdentities(repository, [chat({ id: 'g-1', kind: 'group', peer_user_id: null })], [])
  expect([...imSelectors.chatRowsById(repository.snapshot()).keys()]).toEqual(['g-1'])
  stuck.resolve({ operations: [], hasMore: false })
  await runtime.whenIdle()
})

it('rows the server no longer holds: the cursor jumps to the whole list read', async ({ onTestFinished }) => {
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  const syncSince = vi.fn(async (cursor: string) => {
    if (cursor === '0') throw new Error('revision gap after 0, first available 4000')
    return { operations: [], hasMore: false }
  })
  const readWhole = vi.fn(async (_signal: AbortSignal, again: boolean) => again ? '5000' : '0')
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, { syncSince, subscribeWake: () => () => {}, readWhole })
  onTestFinished(() => runtime.stop())

  runtime.start()
  await runtime.whenIdle()

  expect(readWhole.mock.calls.map(([, again]) => again)).toEqual([false, true])
  expect(syncSince.mock.calls.map(([cursor]) => cursor)).toEqual(['0'])
  expect(selectCursor(repository.snapshot())).toEqual({ revision: '5000' })
})

it('a page that falls short again right after the jump goes to the retry backoff instead of reading the whole list in a loop', async ({ onTestFinished }) => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  // The whole read is as of 4000 but the log now starts at 4500: every page is a gap.
  const syncSince = vi.fn(async (cursor: string): Promise<AccountRevisionPage> => { throw new Error(`revision gap after ${cursor}, first available 4500`) })
  let runtime: ReturnType<typeof createAccountRevisionRuntime> | null = null
  const readWhole = vi.fn(async (_signal: AbortSignal, again: boolean) => {
    if (again) runtime!.wake('4600')
    return again ? '4000' : '0'
  })
  runtime = createAccountRevisionRuntime(repository.accountId, repository, { syncSince, subscribeWake: () => () => {}, readWhole })
  onTestFinished(() => runtime.stop())

  runtime.start()
  await expect(runtime.whenIdle()).rejects.toThrow('falls short again')
  expect(readWhole).toHaveBeenCalledTimes(2)
  expect(syncSince.mock.calls.map(([cursor]) => cursor)).toEqual(['0', '4000'])

  await vi.advanceTimersByTimeAsync(999)
  expect(syncSince).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1)
  await expect(runtime.whenIdle()).rejects.toThrow('falls short again')
  expect(readWhole).toHaveBeenCalledTimes(3)
})

it('a whole read that does not reach past the page that fell short is no answer: the drain fails and tries again', async ({ onTestFinished }) => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  let lagging = true
  const readWhole = vi.fn(async () => lagging ? '0' : '900')
  const runtime = createAccountRevisionRuntime(repository.accountId, repository, { syncSince: pagesUpTo(() => 900), subscribeWake: () => () => {}, readWhole })
  onTestFinished(() => runtime.stop())
  runtime.start()
  await expect(runtime.whenIdle()).rejects.toThrow('falls short again')
  lagging = false
  await vi.advanceTimersByTimeAsync(1000)
  await runtime.whenIdle()
  expect(selectCursor(repository.snapshot())).toEqual({ revision: '900' })
})

it('a jump has every consumer read again once, before the operations that follow it', async ({ onTestFinished }) => {
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  const far = 9500
  let head = 0
  const syncSince = pagesUpTo(() => head, 'chat_changed', { chat_id: 'c' })
  const coordinator = createAccountRevisionCoordinator(repository.accountId, repository, {
    syncSince, subscribeWake: () => () => {}, readWhole: async (_signal, again) => again ? String(far) : '0',
  })
  onTestFinished(() => coordinator.stop())
  const order: string[] = []
  coordinator.subscribe('chat_changed', (operations) => { order.push(...operations.map(operation => `op:${operation.revision}`)) }, () => { order.push('resync') })

  coordinator.start()
  await coordinator.whenIdle()
  head = far + 2
  coordinator.back()
  coordinator.wake(String(far + 2))
  await coordinator.whenIdle()
  await coordinator.whenIdle()

  expect(order).toEqual(['resync', `op:${far + 1}`, `op:${far + 2}`])
  expect(repository.snapshot().view.filter(row => row.key.startsWith('account-revision-operation:'))).toEqual([])
})

it('a jump that comes while a consumer is reading again has it read once more: the last value wins', async ({ onTestFinished }) => {
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  let whole = 0
  const coordinator = createAccountRevisionCoordinator(repository.accountId, repository, {
    syncSince: pagesUpTo(() => 0), subscribeWake: () => () => {}, readWhole: async () => String(whole),
  })
  onTestFinished(() => coordinator.stop())
  const first = Promise.withResolvers<void>()
  let shown = -1
  const resync = vi.fn(async () => {
    const value = whole
    if (resync.mock.calls.length === 1) await first.promise
    shown = value
  })
  coordinator.subscribe('device_changed', () => {}, resync)
  coordinator.start()
  await coordinator.whenIdle()

  whole = 600
  coordinator.back()
  await vi.waitFor(() => expect(resync).toHaveBeenCalledTimes(1))
  whole = 1200
  coordinator.back()
  await vi.waitFor(() => expect(selectCursor(repository.snapshot())).toEqual({ revision: '1200' }))
  first.resolve()
  await vi.waitFor(() => expect(shown).toBe(1200))
  expect(resync).toHaveBeenCalledTimes(2)
})

it('a consumer whose read fails after a jump reads again on its own clock; the others do not', async ({ onTestFinished }) => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const repository = await openRepository()
  onTestFinished(() => repository.close())
  const readWhole = vi.fn(async (_signal: AbortSignal, again: boolean) => again ? '700' : '0')
  const coordinator = createAccountRevisionCoordinator(repository.accountId, repository, { syncSince: pagesUpTo(() => 0), subscribeWake: () => () => {}, readWhole })
  onTestFinished(() => coordinator.stop())
  const failing = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined)
  const fine = vi.fn()
  coordinator.subscribe('device_changed', () => {}, failing)
  coordinator.subscribe('friendship_changed', () => {}, fine)
  coordinator.start()
  await coordinator.whenIdle()
  coordinator.back()
  await coordinator.whenIdle().catch(() => undefined)
  expect([failing.mock.calls.length, fine.mock.calls.length]).toEqual([1, 1])
  await vi.advanceTimersByTimeAsync(1000)
  expect([failing.mock.calls.length, fine.mock.calls.length, readWhole.mock.calls.length]).toEqual([2, 1, 2])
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
    readWhole: async () => '0',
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

it('with no cursor yet, the cursor is the whole read the start already made, one page follows it, and no consumer reads again', async ({ onTestFinished }) => {
  const repository = await openImRepository('revision-runtime-user', { adapter: createMemoryLocalSyncDb() })
  onTestFinished(() => repository.close())
  const syncSince = pagesUpTo(() => 7, 'chat_changed', { chat_id: 'c' })
  const readWhole = vi.fn(async (_signal: AbortSignal, _again: boolean) => '5')
  const coordinator = createAccountRevisionCoordinator(repository.accountId, repository, { syncSince, subscribeWake: () => () => {}, readWhole })
  onTestFinished(() => coordinator.stop())
  const resync = vi.fn()
  coordinator.subscribe('chat_changed', () => {}, resync)

  coordinator.start()
  await coordinator.whenIdle()
  await coordinator.whenIdle()
  expect(readWhole.mock.calls.map(([, again]) => again)).toEqual([false])
  expect(syncSince.mock.calls.map(([cursor]) => cursor)).toEqual(['5'])
  expect(resync).not.toHaveBeenCalled()
})
