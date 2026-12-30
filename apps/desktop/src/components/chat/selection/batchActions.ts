/**
 * @@@conversation-multi-select - what the batch bar can do with the selected conversations. One rule for every action:
 * it changes the selected rows that are not in the wanted state yet; when none is left it offers the opposite
 * (取消置顶, 开启通知, 设为未读). A bar button that acts on only part of the selection says how many.
 */
export type SelectedConversation = {
  id: string
  /** A session without a DM can take agent actions only. */
  sessionOnly?: boolean
  unread: boolean
  pinned: boolean
  muted: boolean
  canHide: boolean
  /** An agent of mine that is not archived. */
  agent: { id: string; name: string } | null
  /** It is on a machine, so its model can be changed. */
  onMachine: boolean
}

export type BatchActions = {
  read: { mark: 'read' | 'unread'; ids: string[] }
  pin: { pinned: boolean; ids: string[] }
  notifications: { muted: boolean; ids: string[] }
  hide: string[]
  models: { id: string; name: string }[]
  archive: { chatId: string; id: string; name: string }[]
}

/** Toward `true` while any selected row is not there yet, else back to `false` for all of them. */
function toward(rows: readonly SelectedConversation[], is: (row: SelectedConversation) => boolean) {
  const rest = rows.filter((row) => !is(row))
  const on = rows.length === 0 || rest.length > 0
  return { on, ids: (on ? rest : rows).map((row) => row.id) }
}

export function batchActions(rows: readonly SelectedConversation[]): BatchActions {
  const chats = rows.filter(row => !row.sessionOnly)
  const unread = chats.filter((row) => row.unread)
  const pin = toward(chats, (row) => row.pinned)
  const mute = toward(chats, (row) => row.muted)
  return {
    read: unread.length > 0 ? { mark: 'read', ids: unread.map((row) => row.id) } : { mark: 'unread', ids: chats.map((row) => row.id) },
    pin: { pinned: pin.on, ids: pin.ids },
    notifications: { muted: mute.on, ids: mute.ids },
    hide: chats.filter((row) => row.canHide).map((row) => row.id),
    models: rows.flatMap((row) => row.agent && row.onMachine ? [row.agent] : []),
    archive: rows.flatMap((row) => row.agent ? [{ chatId: row.id, ...row.agent }] : []),
  }
}

/** The number on a bar button: only when the action leaves part of the selection out. */
export function partialCount(applies: number, selected: number): number | undefined {
  return applies > 0 && applies < selected ? applies : undefined
}
