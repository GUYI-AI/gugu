/**
 * A small model of the server for the table's property tests: the rules of gugu-supabase's list row (my_list, the
 * per-seat list_v, the group's head_seq) over one person's conversations. Every action returns the events it sends,
 * in the wire shape, so the parsers are under test too.
 */
export const ME = 'me'
type Message = { id: string; seq: number; sender: string; call: 'explicit' | 'peer' | null; whisper: boolean; deleted: boolean }
type Chat = {
  id: string; kind: 'dm' | 'group' | 'topic'; source: string | null; name: string; archived: boolean; messages: Message[]
  seat: { pinned: boolean; level: string; settings: number; read: number; version: number } | null; closed: boolean; list_v: number
}
export type Sent = { channel: string; event: string; payload: Record<string, unknown> }

export function createServer() {
  const chats = new Map<string, Chat>(), heads = new Map<string, number>()
  let ids = 0
  const at = (n: number) => new Date(1_700_000_000_000 + n * 1000).toISOString()
  const groupOf = (c: Chat) => c.kind === 'group' ? c.id : c.source
  const take = (group: string) => { const n = (heads.get(group) ?? 0) + 1; heads.set(group, n); return n }
  const inList = (c: Chat) => !!c.seat && !c.closed && !c.archived
  const preview = (m: Message) => ({ id: m.id, seq: m.seq, created_at: at(m.seq), preview: m.id, content_type: 'text', sender_user_id: m.sender })
  const line = (c: Chat) => {
    const shown = c.messages.findLast(m => !m.whisper && !m.deleted)
    return {
      id: c.id, kind: c.kind, status: c.archived ? 'archived' : 'active', name: c.name, created_at: at(0), latest_seq: c.messages.length,
      ...(c.source ? { source_chat_id: c.source } : {}), ...(c.kind === 'dm' ? {} : { head_seq: heads.get(groupOf(c)!) ?? 0 }),
      ...(shown ? { preview: preview(shown) } : {}),
    }
  }
  const row = (c: Chat) => {
    const seat = c.seat!, unread = c.messages.filter(m => m.seq > seat.read && m.sender !== ME && !m.deleted)
    const calls = unread.filter(m => m.call), explicit = calls.find(m => m.call === 'explicit'), shared = line(c)
    const position = (m: Message | undefined) => m && { message_id: m.id, seq: m.seq }
    const latest = calls.at(-1)
    return JSON.parse(JSON.stringify({
      ...shared, list_v: String(c.list_v), role: 'member', is_pinned: seat.pinned, notification_level: seat.level,
      settings_version: seat.settings, last_read_seq: seat.read, version: seat.version, native_personal_activity_revision: '0',
      ...(c.kind === 'dm' ? { peer_user_id: `peer-of-${c.id}` } : {}), first_unread: position(unread[0]), calls: calls.length,
      first_call: position(explicit), ...(latest && latest.id === shared.preview?.id ? { latest_call_is_preview: true }
        : { latest_call: latest && { ...preview(latest), id: undefined, message_id: latest.id } }),
    })) as Record<string, unknown>
  }
  const user = (event: string, c: Chat, payload: object): Sent => ({ channel: `user:${ME}`, event, payload: { chat_id: c.id, ...payload } })
  const head = (event: string, c: Chat, payload: object): Sent => {
    const group = groupOf(c)!
    return { channel: `chat:${group}:head`, event, payload: { chat_id: group, ...(c.kind === 'topic' ? { topic_id: c.id } : {}), head_seq: take(group), ...payload } }
  }
  const peerOf = (c: Chat) => ({ id: `peer-of-${c.id}`, type: 'human', display_name: c.id })
  const left = (c: Chat, kind: string) => { c.list_v += 1; return user('list', c, { kind, list_v: String(c.list_v) }) }
  const joined = (c: Chat, read = false) => { c.list_v += 1; return user('list', c, { kind: 'joined', list_v: String(c.list_v), ...(read ? { read: true } : { row: row(c), ...(c.kind === 'dm' ? { people: [peerOf(c)] } : {}) }) }) }
  const self = (c: Chat, payload: object) => { c.list_v += 1; return user('self', c, { ...payload, list_v: String(c.list_v) }) }
  const topicsOf = (group: string) => [...chats.values()].filter(c => c.source === group)
  const freshSeat = (c: Chat) => ({ pinned: false, level: 'all', settings: 0, read: c.messages.length, version: 0 })

  return {
    chats, inList, groupOf,
    add(id: string, kind: Chat['kind'], source: string | null = null, seated = true): Sent[] {
      const c: Chat = { id, kind, source, name: id, archived: false, messages: [], seat: null, closed: false, list_v: 0 }
      chats.set(id, c)
      if (!seated) return []
      c.seat = freshSeat(c)
      return [joined(c)]
    },
    message(id: string, sender: string, call: boolean, whisper = false): Sent[] {
      const c = chats.get(id)!
      const m: Message = { id: `m${ids++}`, seq: c.messages.length + 1, sender, whisper, deleted: false,
        call: sender === ME ? null : c.kind === 'dm' ? 'peer' : call || whisper ? 'explicit' : null }
      c.messages.push(m)
      const summary = { seq: m.seq, message_id: m.id, sender_user_id: sender, preview: preview(m) }
      if (c.kind !== 'dm' && !whisper) return [head('head', c, { ...summary, calls: m.call ? [ME] : [] })]
      if (!c.seat) return []
      if (sender !== ME) return [user('call', c, { reason: whisper ? 'named' : 'peer', row: { id: m.id, seq: m.seq, is_whisper: whisper }, preview: preview(m) })]
      return whisper ? [user('sent', c, { row: { is_whisper: true } })] : [user('head', c, summary)]
    },
    remove(id: string, index: number): Sent[] {
      const c = chats.get(id)!, m = c.messages[index]
      if (!m || m.deleted || m.whisper) return []
      m.deleted = true
      if (c.kind !== 'dm') return [head('row', c, { seq: m.seq })]
      if (!inList(c)) return []
      c.list_v += 1
      return [user('row', c, { list_v: String(c.list_v), seq: m.seq, row: row(c) })]
    },
    rename(id: string, name: string): Sent[] {
      const c = chats.get(id)!
      if (c.kind === 'dm') return []
      c.name = name
      const sent = head('row', c, {})
      sent.payload.line = line(c)
      return [sent]
    },
    read(id: string, upTo: number): Sent[] {
      const c = chats.get(id)!
      if (!c.seat || upTo <= c.seat.read) return []
      Object.assign(c.seat, { read: Math.min(upTo, c.messages.length), version: c.seat.version + 1 })
      return [self(c, { kind: 'read', value: c.seat.read, version: c.seat.version })]
    },
    settings(id: string, change: { pinned: boolean } | { level: string }): Sent[] {
      const c = chats.get(id)!
      if (!c.seat) return []
      Object.assign(c.seat, change, { settings: c.seat.settings + 1 })
      return [self(c, { ...('pinned' in change ? { kind: 'pin', value: change.pinned } : { kind: 'mute', value: change.level }), settings_version: c.seat.settings })]
    },
    /** Leaving a group deletes my seats in its topics too. */
    leave(id: string, kind: 'left' | 'removed'): Sent[] {
      const c = chats.get(id)!
      const gone = [c, ...topicsOf(id)].filter(room => room.seat && c.kind !== 'dm')
      return gone.flatMap(room => { const was = inList(room); room.seat = null; return was || room === c ? [left(room, kind)] : [] })
    },
    join(id: string, read = false): Sent[] {
      const c = chats.get(id)!
      if (c.seat || c.archived) return []
      c.seat = freshSeat(c)
      return [joined(c, read)]
    },
    close: (id: string): Sent[] => { const c = chats.get(id)!; if (c.kind !== 'dm' || c.closed) return []; c.closed = true; return [left(c, 'closed')] },
    /** Archiving a group archives its topics in the same commit. */
    archive(id: string): Sent[] {
      const c = chats.get(id)!
      if (c.kind === 'dm' || c.archived) return []
      return [c, ...topicsOf(id).filter(topic => !topic.archived)].flatMap(room => { room.archived = true; return room.seat ? [left(room, 'archived')] : [] })
    },
    myList(asked: readonly string[] | null) {
      const listed = [...chats.values()].filter(c => inList(c) && (!asked || asked.includes(c.id)))
      return {
        complete: true, personal_state_observed_revision: '1', rows: listed.map(row),
        people: listed.filter(c => c.kind === 'dm').map(peerOf),
      }
    },
    isMember: (id: string) => !!chats.get(id)?.seat,
    topics: (group: string) => chats.get(group)?.seat ? topicsOf(group).filter(c => !c.archived).map(c => c.id) : [],
    /** Whether the server would still let me read its messages. */
    readable(id: string): boolean {
      const c = chats.get(id)!
      if (c.kind !== 'topic') return !!c.seat
      const source = chats.get(c.source!)!
      return !!source.seat && (!c.archived || source.archived)
    },
  }
}
