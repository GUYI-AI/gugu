// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { AccountImRepository } from '@/lib/imRepository'
import { createChatListProjectionLedger, useChatProjectionBinding } from '@/store/chatListProjection'
import { chat, createReactHarness } from '../../../support/testHarness'

const fixture = vi.hoisted(() => ({
  writeSnapshot: vi.fn(),
  isOnScreen: vi.fn(),
  prepareRead: vi.fn(),
  persistRead: vi.fn(),
}))

vi.mock('@/lib/chatSnapshotPublication', () => ({
  publishChatSnapshot: fixture.writeSnapshot,
  readDurableList: () => null,
}))
vi.mock('@/lib/onScreenChat', () => ({ isChatOnScreen: fixture.isOnScreen }))
vi.mock('@/store/chatRealtimeMutations', () => ({ prepareProjectedReadWatermark: fixture.prepareRead }))

function fixtureRepository(accountId: string): AccountImRepository {
  return {
    accountId,
    snapshot() { throw new Error('The fixture snapshot should not be read') },
    async transaction() { throw new Error('The fixture transaction should not be used') },
    async putIdentities() {},
    subscribe() { return () => {} },
    async reset() {},
    close() {},
  }
}

describe('chat list projection publication', () => {
  let harness: ReturnType<typeof createReactHarness>
  beforeEach(() => {
    harness = createReactHarness()
    fixture.writeSnapshot.mockReset().mockResolvedValue(undefined)
    fixture.isOnScreen.mockReset().mockReturnValue(false)
    fixture.prepareRead.mockReset().mockImplementation((row: ChatItem, seq: number) => ({
      chat: { ...row, last_read_seq: seq },
      persist: fixture.persistRead,
    }))
    fixture.persistRead.mockReset()
  })
  afterEach(() => harness.cleanup())

  async function mount(rows: ChatItem[] = [], activeChatId: string | null = null) {
    let binding: ReturnType<typeof useChatProjectionBinding> | undefined
    const original = fixtureRepository('fixture-original')
    const deps: Parameters<typeof useChatProjectionBinding>[0] = {
      ledger: createChatListProjectionLedger(),
      repositoryRef: { current: original },
      getRepository: async () => original,
      chatsRef: { current: rows },
      activeChatIdRef: { current: activeChatId },
      requestSeqRef: { current: 0 },
      notifications: { chatMessages: false, sound: false },
      canAcknowledge: () => true,
      visibleSeqOf: () => 4,
      setChats: vi.fn(),
      onActiveRevoked: vi.fn(),
      conversations: { readSeqsOf: () => undefined },
    }
    function Shell() {
      binding = useChatProjectionBinding(deps)
      return null
    }
    await harness.render(<Shell />)
    if (!binding) throw new Error('Missing projection binding')
    return { binding, deps }
  }

  it('drops the result of a pending snapshot when the owner switches accounts', async () => {
    const { binding, deps } = await mount()
    const pending = Promise.withResolvers<void>()
    fixture.writeSnapshot.mockReturnValueOnce(pending.promise)
    const publication = binding.publish([chat({ id: 'old-account-chat' })], [], { requestSeq: 1, notify: false })
    await vi.waitFor(() => expect(fixture.writeSnapshot).toHaveBeenCalledTimes(1))

    const replacement = [chat({ id: 'new-account-chat' })]
    deps.repositoryRef.current = fixtureRepository('fixture-replacement')
    deps.chatsRef.current = replacement
    pending.resolve()
    await publication

    expect(deps.setChats).not.toHaveBeenCalled()
    expect(deps.chatsRef.current).toBe(replacement)
  })

  it('keeps a newly selected conversation during an older membership revocation', async () => {
    const older = chat({ id: 'older' })
    const newer = chat({ id: 'newer' })
    const { binding, deps } = await mount([older, newer], older.id)
    deps.ledger.seedFromCache([older, newer])
    const pending = Promise.withResolvers<void>()
    fixture.writeSnapshot.mockReturnValueOnce(pending.promise)
    const publication = binding.publish([], [], {
      requestSeq: 1, notify: false, preserveMissingActive: false,
      revokedMembership: (id) => id === older.id,
    })
    await vi.waitFor(() => expect(fixture.writeSnapshot).toHaveBeenCalledTimes(1))

    deps.activeChatIdRef.current = newer.id
    pending.resolve()
    await publication

    expect(deps.onActiveRevoked).toHaveBeenCalledExactlyOnceWith(older.id)
    expect(deps.chatsRef.current).toEqual([newer])
  })

  it('acknowledges only the visible sequence and skips conversations without unread messages', async () => {
    const { binding, deps } = await mount()
    fixture.isOnScreen.mockReturnValue(true)
    const visible = chat({ id: 'visible', last_read_seq: 2, next_message_seq: 10, first_unread: { message_id: 'm3', seq: 3 } })
    const alreadyRead = chat({ id: 'read', last_read_seq: 9, next_message_seq: 10, first_unread: null, calls: 0 })
    await binding.publish([visible, alreadyRead], [], { requestSeq: 1, notify: false })

    expect(fixture.prepareRead).toHaveBeenCalledExactlyOnceWith(visible, 4)
    expect(fixture.persistRead).toHaveBeenCalledTimes(1)
    expect(deps.chatsRef.current.find(({ id }) => id === visible.id)?.last_read_seq).toBe(4)
    expect(deps.chatsRef.current.find(({ id }) => id === alreadyRead.id)).toBe(alreadyRead)
  })
})
