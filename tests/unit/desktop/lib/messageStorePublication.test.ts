import { afterEach, expect, it, vi } from 'vitest'
import { displayIdentity, message } from '../../../support/testHarness'
import { createMemoryLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'
import { confirmSentMessage, imSelectors, openImRepository, type OutboxRecord } from '../../../../apps/desktop/src/lib/imRepository'
import { acceptMessageWrites, clearMessageWindows, initializeMessageWindows, messageWindow, publishMessageWindows, setMessageWindow } from '../../../../apps/desktop/src/lib/messageWindows'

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

// @@@contiguous-window: the cache only adds what is published. Across a hole (the store's call), what was published
// before is named as left behind with the new stretch; a window merely moving on names nothing.
it('names what was published before as left behind only when the next window starts across a hole', () => {
  initializeMessageWindows('viewer')
  const publish = vi.fn()
  publishMessageWindows('viewer', publish)
  setMessageWindow('viewer', 'room', null, [row('jumped', 21)])
  const tail = Array.from({ length: 30 }, (_, i) => row('tail' + i, 41 + i))
  setMessageWindow('viewer', 'room', null, tail, true)
  expect(publish.mock.calls.at(-1)).toEqual(['room', tail, undefined, ['jumped']])
  const later = Array.from({ length: 30 }, (_, i) => row('later' + i, 81 + i))
  setMessageWindow('viewer', 'room', null, later)
  expect(publish.mock.calls.at(-1)).toEqual(['room', later, undefined, undefined])
})

// A view change (hiding or clearing for myself) is one batch that clears the conversation and writes its rows again. Its
// rows are read back from the store after (@@@contiguous-window), so the clear waits for them: never drawn empty between.
it('a batch that clears a conversation and writes rows into it again publishes the clear with the rows read back', () => {
  initializeMessageWindows('viewer')
  const publish = vi.fn()
  publishMessageWindows('viewer', publish)
  setMessageWindow('viewer', 'room', null, [row('old', 2), row('kept', 3)])
  publish.mockClear()
  const kept = row('kept', 3)
  expect(acceptMessageWrites('viewer', [{ type: 'deleteChat', chatId: 'room' }, { type: 'put', message: kept }])).toEqual([{ chatId: 'room', root: null }])
  expect(publish).not.toHaveBeenCalled()
  setMessageWindow('viewer', 'room', null, [kept])
  expect(publish.mock.calls).toEqual([['room', null], ['room', [kept], undefined, undefined]])
  // My view changed: each stored row deleted, the answer's written again, in one batch.
  publish.mockClear()
  acceptMessageWrites('viewer', [{ type: 'delete', chatId: 'room', id: 'kept' }, { type: 'put', message: kept }])
  expect(publish).not.toHaveBeenCalled()
  setMessageWindow('viewer', 'room', null, [kept])
  expect(publish.mock.calls).toEqual([['room', [], ['kept']], ['room', [kept], undefined, undefined]])
  // Nothing written again: what went is published at once.
  acceptMessageWrites('viewer', [{ type: 'delete', chatId: 'room', id: 'kept' }])
  expect(publish.mock.calls.at(-1)).toEqual(['room', [], ['kept']])
  acceptMessageWrites('viewer', [{ type: 'deleteChat', chatId: 'room' }])
  expect(publish.mock.calls.at(-1)).toEqual(['room', null])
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
