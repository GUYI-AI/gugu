import { afterEach, beforeEach, expect, it } from 'vitest'
import { imSelectors, openImRepository, type AccountImRepository, type OutboxRecord } from '@/lib/imRepository'
import { askPeople } from '@/lib/displayIdentity'
import { createMemoryLocalSyncDb } from '@/lib/localSyncDb'
import { displayIdentity } from '../../../support/testHarness'

const accountId = 'transaction-owner'
let adapter: ReturnType<typeof createMemoryLocalSyncDb>
let repository: AccountImRepository

beforeEach(async () => {
  adapter = createMemoryLocalSyncDb()
  repository = await openImRepository(accountId, { adapter })
})

afterEach(() => {
  repository.close()
  adapter.close()
})

it('keeps a same-transaction identity removal terminal against an older observation', async () => {
  const peer = displayIdentity('peer', { display_name: 'Original' })
  const removed = { ...peer, removed_at: '2026-01-01T00:00:00.000Z' }
  await repository.transaction(tx => {
    tx.putIdentity(peer)
    tx.putIdentity(removed)
    tx.putIdentity({ ...peer, display_name: 'Late observation' })
  })
  expect(imSelectors.identitiesById(repository.snapshot()).peer).toMatchObject({
    display_name: 'Original', removed_at: removed.removed_at,
  })
})

it('of two answers about a person the one asked for later stays, whichever comes first; what I save here is later than both', async () => {
  const peer = displayIdentity('peer'), named = (display_name: string) => ({ ...peer, display_name })
  const held = () => imSelectors.identitiesById(repository.snapshot()).peer?.display_name
  const [first, second, third] = [askPeople(), askPeople(), askPeople()]
  await repository.putIdentities([named('new')], second)
  await repository.putIdentities([named('old')], first)
  expect(held()).toBe('new')
  await repository.putIdentities([named('newer')], third)
  expect(held()).toBe('newer')
  const asked = askPeople()
  await repository.putIdentities([named('mine')])
  await repository.putIdentities([named('newer')], asked)
  expect(held()).toBe('mine')
})

it('preserves a legacy queued send when the cache is cleared', async () => {
  const stamp = '2026-01-01T00:00:00.000Z'
  const record: OutboxRecord = {
    clientMessageId: 'pending', chatId: 'room', senderUserId: accountId,
    payload: {
      content: 'Draft send', contentType: 'text', toUserIds: null, replyToMessageId: null,
      threadRootId: null, isThreadRoot: false, isWhisper: false,
    },
    state: 'pending', attempts: 0, lastError: null, enqueuedAt: stamp, updatedAt: stamp,
  }
  repository.close()
  await adapter.commit([{ type: 'put', store: 'outbox', value: { accountId, id: record.clientMessageId, value: record } }])
  repository = await openImRepository(accountId, { adapter })
  await repository.transaction(tx => tx.clear())
  expect(repository.snapshot().outbox.map(row => row.value)).toEqual([record])
})
