// @vitest-environment jsdom
// The account's events channel standing again wakes its log once: the account beat resumes the drain (its backoff starts
// over); the source itself only passes on what the channel says. Two wakes were two sync_since for one channel.
import { noteJoining, resetConnectionOwner } from '../../../support/connectionOwner'
import { act, createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

const bus = vi.hoisted(() => ({ stood: () => {}, deliver: (_payload: unknown) => {} }))
const syncSince = vi.hoisted(() => vi.fn(async () => ({ data: { operations: [], has_more: false }, error: null })))
vi.mock('@/lib/supabase', () => ({ dataClient: { schema: () => ({ rpc: () => ({ abortSignal: () => syncSince() }) }) } }))
vi.mock('@/lib/realtimeChannel', () => ({
  subscribePrivateUserEventBus: (_user: string, _event: string, deliver: (payload: unknown) => void, options: { onSubscribed?: () => void } = {}) => {
    bus.deliver = deliver
    bus.stood = () => options.onSubscribed?.()
    return {}
  },
  unsubscribePrivateUserEventBus: () => {},
}))

import { createReactHarness } from '../../../support/testHarness'
import { createAccountRevisionCoordinator, type AccountRevisionCoordinator } from '@/lib/accountRevisionCoordinator'
import { ACCOUNT_REVISION_CURSOR_KEY } from '@/lib/accountRevisionCursor'
import { noteChannel } from '@/lib/connection/connectionOwner'
import { openImRepository } from '@/lib/imRepository'
import { createMemoryLocalSyncDb } from '@/lib/localSyncDb'
import { createSupabaseAccountRevisionSource } from '@/lib/supabaseAccountRevisionSource'
import { useAccountStartBeat } from '@/store/accountStartBeat'

const TOPIC = 'gugu:user:me:events'
afterEach(() => resetConnectionOwner())

it('the events channel standing again reads the account log once; a hint on it still reads', async () => {
  const repository = await openImRepository('me', { adapter: createMemoryLocalSyncDb() })
  await repository.transaction((transaction) => { transaction.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision: '5' }) })
  const coordinator = createAccountRevisionCoordinator('me', repository, { ...createSupabaseAccountRevisionSource(), resnapshot: async () => {} })
  const ref = { current: coordinator as AccountRevisionCoordinator | null }
  const ports = { getImRepository: async () => repository, getRevisionCoordinator: async () => coordinator, coordinatorRef: ref, registrationsRef: { current: new Set() },
    paintLocal: () => {}, loadChats: async () => {}, clearChats: () => {}, setChatsLoad: () => {}, repositoryRef: { current: repository } } as never
  function Beat() { useAccountStartBeat('me', ports); return null }
  const harness = createReactHarness()
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); await coordinator.whenIdle() })
  try {
    await harness.render(createElement(Beat))
    coordinator.start()
    await settle()
    syncSince.mockClear()
    // As the channel registry says it: the owner hears the join, then this subscription's own listener.
    noteJoining(TOPIC)
    noteChannel(TOPIC, 'stood')
    bus.stood()
    await settle()
    expect(syncSince).toHaveBeenCalledTimes(1)
    bus.deliver({ revision: '9' })
    await settle()
    expect(syncSince).toHaveBeenCalledTimes(2)
  } finally { harness.cleanup(); coordinator.stop(); repository.close() }
})
