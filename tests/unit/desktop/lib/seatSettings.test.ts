// @vitest-environment node
// @@@seat-settings-hold — my pin or mute: shown at once a version ahead, then the committed version; a rejected write is
// undone only while the row still holds it.
import { describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { ListPatch } from '../../../../apps/desktop/src/store/chatListState'
import { chat } from '../../../support/testHarness'

const answer = vi.hoisted(() => ({ next: null as null | { data: unknown; error: { message: string } | null }, gate: null as null | Promise<void> }))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => {
  const chain: Record<string, unknown> = {}
  for (const name of ['from', 'update', 'eq', 'select']) chain[name] = () => chain
  chain.single = async () => { await answer.gate; return answer.next }
  return { chatDb: chain }
})
const { writeSeatSettings } = await import('../../../../apps/desktop/src/lib/seatSettings')

function list(rows: ChatItem[]) {
  const state = { current: rows }
  const patch = (change: ListPatch) => {
    if (change.kind !== 'row') throw new Error(`a seat write patches rows only, not ${change.kind}`)
    state.current = state.current.map(row => row.id === change.chatId && (!change.when || change.when(row)) ? { ...row, ...change.partial } : row)
  }
  const setRows = (update: (rows: ChatItem[]) => ChatItem[]) => { state.current = update(state.current) }
  return { state, patch, setRows }
}

describe('writeSeatSettings', () => {
  it('shows the pin at once a version ahead, then takes the committed version', async () => {
    const { state, patch } = list([chat({ id: 'c', is_pinned: false, settings_version: 4 })])
    let open!: () => void
    answer.gate = new Promise((resolve) => { open = resolve })
    answer.next = { data: { settings_version: 6 }, error: null }
    const write = writeSeatSettings(state, patch, 'c', 'me', { is_pinned: true })
    expect(state.current[0]).toMatchObject({ is_pinned: true, settings_version: 5 })
    open(); await write
    expect(state.current[0]).toMatchObject({ is_pinned: true, settings_version: 6 })
  })

  it('a rejected mute is undone while the row still holds it', async () => {
    const { state, patch } = list([chat({ id: 'c', notification_level: 'all', is_muted: false, settings_version: 4 })])
    answer.gate = null
    answer.next = { data: null, error: { message: 'denied' } }
    await expect(writeSeatSettings(state, patch, 'c', 'me', { notification_level: 'none' })).rejects.toThrow('denied')
    expect(state.current[0]).toMatchObject({ notification_level: 'all', is_muted: false, settings_version: 4 })
  })

  it('a rejected pin leaves a newer row from another device as it is', async () => {
    const { state, patch, setRows } = list([chat({ id: 'c', is_pinned: false, settings_version: 4 })])
    let open!: () => void
    answer.gate = new Promise((resolve) => { open = resolve })
    answer.next = { data: null, error: { message: 'denied' } }
    const write = writeSeatSettings(state, patch, 'c', 'me', { is_pinned: true })
    setRows((rows) => rows.map((row) => ({ ...row, is_pinned: true, settings_version: 7 })))
    open()
    await expect(write).rejects.toThrow('denied')
    expect(state.current[0]).toMatchObject({ is_pinned: true, settings_version: 7 })
  })
})
