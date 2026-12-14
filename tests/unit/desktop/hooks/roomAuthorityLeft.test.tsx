// @vitest-environment jsdom
// @@@roster-delta: the room's coalesced refresh says when the only change was people leaving, so what hangs on it (who a
// draft would notify) can take them out without asking the server again.
import { describe, expect, it, vi } from 'vitest'
import { useRoomAuthorityRevision } from '@/hooks/useRoomAuthorityRevision'
import { announceRosterChanges } from '@/lib/rosterChanges'
import { createNode, createReactHarness, renderWithAppProviders } from '../../../support/testHarness'
import { act } from 'react'

describe('the room refresh after roster changes', () => {
  it('names who left when that is all; anything else is null', async () => {
    const load = vi.fn(async (_left: readonly string[] | null) => {})
    function Probe() { useRoomAuthorityRevision({ chatId: 'g1', sourceChatId: null, isRoom: true, userId: 'me', loadGroupCollab: load }); return null }
    const ui = createReactHarness()
    try {
      await renderWithAppProviders(ui, createNode(Probe, {}))
      const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 350)))
      act(() => { announceRosterChanges('me', [{ chatId: 'g1', memberId: 'bob', left: true }]) })
      act(() => { announceRosterChanges('me', [{ chatId: 'g1', memberId: 'cy', left: true }, { chatId: 'other', memberId: 'x', left: false }]) })
      await settle()
      act(() => { announceRosterChanges('me', [{ chatId: 'g1', memberId: 'dan', left: false }]) })
      await settle()
      act(() => { announceRosterChanges('me', [{ chatId: 'g1', memberId: 'eve', left: true }]) })
      act(() => { announceRosterChanges('me', [{ chatId: 'g1', memberId: null, left: false }]) })
      await settle()
      expect(load.mock.calls).toEqual([[['bob', 'cy']], [null], [null]])
    } finally { ui.cleanup() }
  })
})
