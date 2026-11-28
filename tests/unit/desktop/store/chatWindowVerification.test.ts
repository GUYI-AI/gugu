// @vitest-environment node
// "Not delivered" marks change without a revision naming the chat: an agent's archival back-fills them (presence_changed
// only), and a message this account sent from another device arrives without them. Both make a held window re-check.
import { describe, expect, it } from 'vitest'
import { WindowVerification } from '../../../../apps/desktop/src/store/chatWindowVerification'
import type { AccountRevisionEvent, AccountRevisionListener } from '../../../../apps/desktop/src/lib/accountRevisionCoordinator'

function setup(observed = new Set<string>()) {
  const listeners = new Map<AccountRevisionEvent, AccountRevisionListener>()
  const windows = new WindowVerification((chatId) => observed.has(chatId))
  windows.watch('me', (event, listener) => { listeners.set(event, listener); return () => listeners.delete(event) })
  const emit = (event: AccountRevisionEvent, payload: unknown) => listeners.get(event)!([{ payload } as never])
  const checked = (chatId: string) => { windows.begin(chatId).overlaysChecked() }
  return { windows, emit, checked }
}
const presence = (revision: number, archivedAt: string | null) => ({ agent_user_id: 'agent-1', presence: {
  agent_user_id: 'agent-1', account_status: 'active', session_archived_at: archivedAt, session_lifecycle_revision: revision,
  runtime_status: 'offline', desired_status: 'online', activity_status: 'idle' } })
const created = (chatId: string, sender: string) => ({ chat_id: chatId, entity_id: 'm1', message: { id: 'm1', chat_id: chatId, sender_user_id: sender } })

describe('a held window re-checks its "not delivered" marks', () => {
  it("when an agent's session lifecycle changes, every chat re-checks once; status changes alone do not", () => {
    const { windows, emit, checked } = setup()
    emit('presence_changed', presence(1, null))
    checked('dm'); checked('group')
    emit('presence_changed', presence(1, null))
    expect(windows.begin('dm').overlaysClean).toBe(true)
    emit('presence_changed', presence(2, '2026-11-28T10:00:00Z'))
    expect(windows.begin('dm').overlaysClean).toBe(false)
    expect(windows.begin('group').overlaysClean).toBe(false)
    checked('dm')
    expect(windows.begin('dm').overlaysClean).toBe(true)
  })
  it('when presence comes without its value (a lifecycle notification)', () => {
    const { windows, emit, checked } = setup()
    checked('dm')
    emit('presence_changed', { agent_user_id: 'agent-1' })
    expect(windows.begin('dm').overlaysClean).toBe(false)
  })
  it('when a message of mine from another device arrives in a closed chat, not one from someone else', () => {
    const { windows, emit, checked } = setup()
    checked('dm')
    emit('message_created', created('dm', 'agent-1'))
    expect(windows.begin('dm').overlaysClean).toBe(true)
    emit('message_created', created('dm', 'me'))
    expect(windows.begin('dm').overlaysClean).toBe(false)
  })
})
