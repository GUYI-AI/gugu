import { expect, it, vi } from 'vitest'
import { resetServer, server } from '../../../support/realtimeServer'

/** The account log over the document's real connection: the runtime, its server source, and the channels, none of them replaced. */
const log = vi.hoisted(() => ({ head: 0, pages: [] as string[] }))
vi.mock('../../../../apps/desktop/src/lib/supabase', async () => {
  const { RealtimeClient } = await import('@supabase/supabase-js')
  const { FakeSocket } = await import('../../../support/realtimeServer')
  const answer = (data: unknown) => {
    const said = Promise.resolve({ data, error: null })
    return { abortSignal: () => Object.assign(said, { maybeSingle: () => said }) }
  }
  return {
    chatDb: {}, identityDb: {},
    dataClient: {
      realtime: new RealtimeClient('wss://backend.test/realtime/v1', { params: { apikey: 'anon' }, transport: FakeSocket as never, reconnectAfterMs: () => 2 ** 31 - 1 }),
      schema: () => ({
        from: () => ({ select: () => answer({ revision: log.head }) }),
        rpc: (_name: string, { p_after_revision: after }: { p_after_revision: string }) => {
          log.pages.push(after)
          const operations = Array.from({ length: log.head - Number(after) }, (_, i) => ({ revision: String(Number(after) + i + 1), event: 'sample', payload: null }))
          return answer({ operations, has_more: false })
        },
      }),
    },
  }
})

resetServer()
const { publishRendererSession } = await import('../../../../apps/desktop/src/lib/sessionPublication')
const { createSupabaseAccountRevisionSource } = await import('../../../../apps/desktop/src/lib/account/supabaseAccountRevisionSource')
const { ACCOUNT_REVISION_CURSOR_KEY, createAccountRevisionRuntime } = await import('../../../../apps/desktop/src/lib/account/accountRevisionRuntime')
const { openImRepository } = await import('../../../../apps/desktop/src/lib/imRepository')
const { createMemoryLocalSyncDb } = await import('../../../../apps/desktop/src/lib/localSyncDb')
const { onSettled, stands } = await import('../../../../apps/desktop/src/lib/connection')

it('its channel stands, and stands again after a break: each time what was written meanwhile is read', async ({ onTestFinished }) => {
  onTestFinished(() => { vi.useRealTimers() })
  publishRendererSession('SIGNED_IN', { access_token: 't1', expires_at: Math.floor(Date.now() / 1_000) + 3_600 } as never)
  const repository = await openImRepository('me', { adapter: createMemoryLocalSyncDb() })
  onTestFinished(() => repository.close())
  await repository.transaction(tx => tx.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision: '0' }))
  const runtime = createAccountRevisionRuntime('me', repository, {
    ...createSupabaseAccountRevisionSource(), resnapshot: async () => { throw new Error('unexpected account snapshot') },
  })
  const applied: string[] = [], settled = vi.fn()
  runtime.register('sample', (operation) => { applied.push(operation.revision) })
  onSettled(settled)
  runtime.start()
  onTestFinished(() => runtime.stop())
  await runtime.whenIdle()
  expect(log.pages).toEqual([])

  // Written after the start's own read, before the channel stood: its broadcast reached nobody.
  log.head = 2
  await vi.advanceTimersByTimeAsync(1_000)
  expect(stands('gugu:user:me:events')).toBe(true)
  expect(settled).toHaveBeenCalledTimes(1)
  await runtime.whenIdle()
  expect(applied).toEqual(['1', '2'])

  server.sockets.at(-1)!.drop()
  log.head = 3
  await vi.advanceTimersByTimeAsync(5_000)
  expect(server.sockets).toHaveLength(2)
  expect(settled).toHaveBeenCalledTimes(2)
  await runtime.whenIdle()
  expect(applied).toEqual(['1', '2', '3'])
  expect(log.pages).toEqual(['0', '2'])

  // Its broadcast carries the head, and one already read asks nothing.
  server.sockets.at(-1)!.push('gugu:user:me:events', 'im_revision_advanced', { revision: '3' })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(log.pages).toEqual(['0', '2'])
})
