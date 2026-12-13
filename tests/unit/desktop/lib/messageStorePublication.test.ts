import { afterEach, expect, it, vi } from 'vitest'
import { displayIdentity, message } from '../../../support/testHarness'
import { createMemoryLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'
import { confirmSentMessage, imSelectors, openImRepository, type OutboxRecord } from '../../../../apps/desktop/src/lib/imRepository'
import { clearMessageWindows, initializeMessageWindows, messageWindow, publishMessageWindows, setMessageWindow } from '../../../../apps/desktop/src/lib/messageWindows'

afterEach(() => clearMessageWindows('viewer'))
const row = (id: string, seq = 1) => message({ id, seq, chat_id: 'room', sender_user_id: 'peer', to_user_ids: ['viewer'] })

it('writes a confirmed send into the message store', async () => {
  initializeMessageWindows('viewer')
  const repository = await openImRepository('viewer', { adapter: createMemoryLocalSyncDb() })
  await confirmSentMessage(repository, { clientMessageId: 'sent' } as OutboxRecord, row('sent', 3))
  expect(messageWindow('viewer', 'room')?.map(item => item.id)).toEqual(['sent'])
  repository.close()
})

it('a store re-read of unchanged rows keeps the published rows and does not publish again', () => {
  initializeMessageWindows('viewer')
  const publish = vi.fn()
  publishMessageWindows('viewer', publish)
  const first = row('kept', 1)
  setMessageWindow('viewer', 'room', null, [first])
  setMessageWindow('viewer', 'room', null, [{ ...first }])
  expect(publish).toHaveBeenCalledTimes(1)
  expect(messageWindow('viewer', 'room')![0]).toBe(first)
  setMessageWindow('viewer', 'room', null, [{ ...first, content: 'edited' }])
  expect(publish).toHaveBeenCalledTimes(2)
})

// @@@contiguous-window: the cache only adds what is published. A row published alone (a jump's single read) and then a
// tail across a hole: the row is withdrawn before the tail is published, so the two are never shown joined.
it('withdraws what was published before when the next window starts across a hole', () => {
  initializeMessageWindows('viewer')
  const publish = vi.fn()
  publishMessageWindows('viewer', publish)
  setMessageWindow('viewer', 'room', null, [row('jumped', 21)])
  const tail = Array.from({ length: 30 }, (_, i) => row('tail' + i, 41 + i))
  setMessageWindow('viewer', 'room', null, tail)
  expect(publish.mock.calls.slice(1)).toEqual([['room', [], ['jumped']], ['room', tail]])
  setMessageWindow('viewer', 'room', null, [...tail, row('next', 71)])
  expect(publish.mock.calls.at(-1)?.[2]).toBeUndefined()
})

// @@@selected-change: a write to other tables must not call an identities subscriber again with the same map. The chat
// store feeds it to a React setter, which keeps every same-value call queued until the provider renders again.
it('calls a repository subscriber again only when what it selected changed', async () => {
  const repository = await openImRepository('viewer', { adapter: createMemoryLocalSyncDb() })
  const seen: string[][] = []
  repository.subscribe(imSelectors.identitiesById, (identities) => seen.push(Object.keys(identities)))
  await repository.transaction(tx => tx.putRoster({ chat_id: 'room', v: 1, seats: [] }))
  await repository.transaction(tx => tx.putIdentity(displayIdentity('peer')))
  await repository.transaction(tx => tx.putIdentity(displayIdentity('peer')))
  expect(seen).toEqual([[], ['peer']])
  repository.close()
})
