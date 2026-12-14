import type { ChatItem } from '../../packages/core/src/shared/types/chat'
import type { AccountList } from '../../apps/desktop/src/lib/sync/accountList'

type Ports = Parameters<typeof import('../../apps/desktop/src/lib/sync/accountList').createAccountList>[0]

/**
 * Stands in for the account's list (lib/sync/accountList.ts) in tests of what the chat provider does around it: `rows`
 * is the list as the server has it, published when the account opens. One opened here is in it from then on, as on the
 * server: open_dm and making a group list it before they return. What the list itself does is accountList.test.ts's.
 */
export function createAccountListStub() {
  const stub = {
    rows: [] as ChatItem[],
    /** It left my list for good, as the list says it. */
    removed: (_id: string): void => undefined,
    /** The whole list cannot be read. */
    fails: false,
    left: [] as Array<{ id: string; reason: 'left' | 'archived'; list_v: string | null }>,
    reset() { stub.rows = []; stub.fails = false; stub.left = [] },
    create(at: Ports): AccountList {
      stub.removed = at.removed
      const publish = () => at.publish([...stub.rows])
      at.load(stub.fails ? { read: false, state: 'failed' } : { read: true, state: 'idle' })
      if (!stub.fails) publish()
      return {
        inView: () => undefined, saw: () => undefined, markRead: async () => undefined, set: async () => undefined,
        groupOf: id => stub.rows.find(row => row.id === id && row.kind === 'topic')?.source_chat_id ?? null,
        refresh: async () => publish(), rows: async ids => stub.rows.filter(row => ids.includes(row.id)),
        opened(chat) { if (!stub.rows.some(row => row.id === chat.id)) stub.rows = [...stub.rows, chat as ChatItem]; publish() }, named: () => undefined, sent: () => undefined, stop: () => undefined,
        left(id, reason, list_v) { stub.left.push({ id, reason, list_v }); stub.rows = stub.rows.filter(row => row.id !== id); publish() },
      } as AccountList
    },
  }
  return stub
}
