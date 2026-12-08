/**
 * chat.my_list's answer for a test's list rows (each { chat, membership, latest_seq, head_seq, first_unread, calls,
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
      ...line, ...(preview ? { preview } : {}),
    }]
  })
  const people = [...new Set(answer.flatMap(row => row.peer_user_id ? [row.peer_user_id] : []))].sort()
    .map(id => ({ id, display_name: `name-${id}`, type: 'human' }))
  return { rows: answer, people, complete: true, personal_state_observed_revision: '0' }
}
