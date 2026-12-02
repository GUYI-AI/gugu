import { expect, it, vi } from 'vitest'
import {
  ACCOUNT_REVISION_CURSOR_KEY,
  createAccountRevisionRuntime,
  type AccountRevisionPage,
} from '../../../../apps/desktop/src/lib/account/accountRevisionRuntime'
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
    subscribeWake: (_account, onWake) => {
      wake = onWake
      return unsubscribe
    },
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

  expect(syncSince).toHaveBeenCalledExactlyOnceWith('0', 100, expect.any(AbortSignal))
  expect(published).toHaveBeenCalledTimes(1)
  expect(published).toHaveReturnedWith({ revision: '1' })
  expect(selectCursor(repository.snapshot())).toEqual({ revision: '1' })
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
