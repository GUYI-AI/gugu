import { afterEach, beforeEach, expect, it } from 'vitest'
import { imSelectors, openImRepository, type AccountImRepository, type OutboxRecord } from '@/lib/imRepository'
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

it('reads the latest staged view write and stops at matching deletes and clears', async () => {
  await repository.transaction(tx => tx.putView('layout', 'persisted'))
  await repository.transaction(tx => {
    expect(tx.readView('layout')).toBe('persisted')
    tx.putView('layout', 'staged one')
    tx.putView('other', 'staged other')
    tx.delete('view', [accountId, 'other'])
    expect(tx.readView('layout')).toBe('staged one')
    tx.delete('view', [accountId, 'layout'])
    expect(tx.readView('layout')).toBeUndefined()
    tx.putView('layout', 'staged two')
    expect(tx.readView('layout')).toBe('staged two')
    tx.clear()
    expect(tx.readView('layout')).toBeUndefined()
    tx.putView('layout', 'after clear')
    expect(tx.readView('layout')).toBe('after clear')
  })
  expect(imSelectors.view('layout')(repository.snapshot())).toBe('after clear')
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

it('preserves a legacy queued send when the cached view is cleared', async () => {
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
  await repository.transaction(tx => tx.putView('layout', 'cached'))
  await repository.transaction(tx => tx.clear())
  expect(repository.snapshot().outbox.map(row => row.value)).toEqual([record])
  expect(imSelectors.view('layout')(repository.snapshot())).toBeUndefined()
})
