/**
 * chat.my_list's answer for a test's list rows (each { chat, membership (with its list_v), latest_seq, head_seq, first_unread, calls,
 * first_call, preview, latest_call? }): the asked rows (all without ids), each with its direct conversation's peer — the
 * other seat in `seats` — and that peer in people[]. A deleted conversation is not listed (the server's seat rule).
 */
type Row = Record<string, unknown> & { chat: Record<string, unknown> & { id: string; kind: string }; membership?: Record<string, unknown> }
export function myListAnswer(rows: readonly Row[], ids: readonly string[] | undefined, seats: ReadonlyArray<Record<string, unknown>>, viewer: string) {
  const listed = rows.filter(row => (!ids || ids.includes(row.chat.id)) && !row.membership?.conversation_deleted_at)
  const peerOf = (chatId: string) => seats.find(seat => seat.chat_id === chatId && seat.user_id !== viewer)?.user_id as string | undefined
  const answer = listed.flatMap(({ chat, membership = {}, preview, ...line }) => {
    const peer = chat.kind === 'dm' ? peerOf(chat.id) : undefined
    if (chat.kind === 'dm' && !peer) return []
    const { last_message_at: _at, last_message_preview: _preview, ...conversation } = chat
    return [{
      ...conversation, peer_user_id: peer, role: membership.role, notification_level: membership.notification_level,
      is_pinned: membership.is_pinned, last_read_seq: membership.last_read_seq, version: membership.version,
      native_personal_activity_at: membership.native_personal_activity_at, native_personal_activity_revision: membership.native_personal_activity_revision,
      // My seat's list version (@@@list-v): a test moves it with the events it applies to that seat.
      list_v: String(membership.list_v ?? 0),
      ...line, ...(preview ? { preview } : {}),
    }]
  })
  const people = [...new Set(answer.flatMap(row => row.peer_user_id ? [row.peer_user_id] : []))].sort()
    .map(id => ({ id, display_name: `name-${id}`, type: 'human' }))
  return { rows: answer, people, complete: true, personal_state_observed_revision: '0' }
}

/**
 * chat.list_rosters' answer for a test's seats: the asked rooms I sit in (without ids: every group I sit in), each whole,
 * seats as [user_id, role, type, listen_mode].
 */
export function listRostersAnswer(seats: ReadonlyArray<Record<string, unknown>>, ids: readonly string[] | undefined, viewer: string, isGroup: (chatId: string) => boolean) {
  const mine = [...new Set(seats.filter(seat => seat.user_id === viewer).map(seat => String(seat.chat_id)))]
  const rooms = mine.filter(id => ids ? ids.includes(id) : isGroup(id)).sort().map(chat_id => ({
    chat_id, complete: true, roster_v: seats.filter(seat => seat.chat_id === chat_id).length,
    seats: seats.filter(seat => seat.chat_id === chat_id).map(seat => [seat.user_id, seat.role ?? 'member', 'human', null]),
  }))
  const people = [...new Set(rooms.flatMap(room => room.seats.map(([userId]) => String(userId))))].sort()
    .map(id => ({ id, display_name: `name-${id}`, type: 'human' }))
  return { rooms, people, complete: true }
}
