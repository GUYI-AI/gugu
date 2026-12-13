/**
 * @@@conversation-cell - one conversation of mine: is it in my list, the conversation, my seat, its last message and my
 * unread. Pure: cells.ts owns the table and the clock.
 *
 * Every part carries the server number it is as of, and a part only moves to a higher one, so reads and pushes may
 * arrive in any order, twice, or late:
 * - my list and my seat: the seat's `list_v`, which every event about the seat and every whole row carries;
 * - the conversation itself (name, avatar, status): its group's `head_seq`; a direct one's, which has no head, `list_v`;
 * - last message and unread: the last whole row (`base`) plus the messages announced after it (`tail`). Nothing is
 *   counted up in place: both are computed from the two, so a message counts once whichever way it came.
 */
import type { ChatKind, ChatMessagePosition, ChatStatus, GroupMemberRole, NotificationLevel } from '@gugu/core/shared/types/chat'

export type OutReason = 'left' | 'removed' | 'archived' | 'closed' | 'offline' | 'unlisted'

export type ChatFacts = {
  kind: ChatKind; status: ChatStatus; public_id: number | null; name: string | null; avatar_url: string | null
  created_at: string; source_chat_id: string | null; pinned_message_id: string | null
}
/** The server's preview object as it came; the list draws its words (a quoted message's line is read there). */
export type Preview = { id: string; seq: number; created_at: string } & Record<string, unknown>
export type ReadPosition = { seq: number; version: number }
export type Activity = { at: string | null; revision: string }
export type SeatFacts = {
  role: GroupMemberRole | null; is_pinned: boolean; notification_level: NotificationLevel; settings_version: number
  read: ReadPosition; activity: Activity
}
export type Unread = { first_unread: ChatMessagePosition | null; calls: number; first_call: ChatMessagePosition | null; latest_call: Preview | null }

/** A whole row of my list, as my_list or a carried event gives it: one moment of the server. */
export type ListRow = Unread & {
  id: string; list_v: string; head_seq: number | null; latest_seq: number; settings_v: number | null
  chat: ChatFacts; peer_user_id: string | null; seat: SeatFacts; preview: Preview | null
}
/** A new message as its event announces it. `head_seq`: null when it came on my own channel. */
export type NewMessage = {
  id: string; seq: number; head_seq: number | null; mine: boolean; call: 'explicit' | 'peer' | null
  /** A whisper is unread and may call me, but is no one's last message in the list. */
  whisper: boolean; send_group_id: string | null; preview: Preview | null
}

/**
 * @@@mine - what I set here and the server has not said back yet. It shows over the seat from the moment I do it; the
 * seat under it goes on taking what the server says. A pin or a mute goes with the first seat as of `until`, the
 * settings version its write committed (null while the write is out); a read once the seat is read as far.
 */
type Held<T> = { value: T; by: Setting; until: number | null }
type Mine = { is_pinned?: Held<boolean>; notification_level?: Held<NotificationLevel>; read?: number }
export type Setting = { is_pinned: boolean } | { notification_level: NotificationLevel }

type At<V, T> = { v: V; value: T }
type TailMessage = NewMessage & { at: number }
type Base = Unread & {
  head_seq: number; latest_seq: number; list_v: string; preview: Preview | null; preview_mine: boolean; at: number
  /** Its unread is not the row's own and may lack a message the row was the first to bring (@@@read-since): how far the
   * server knew I had read when it wrote the row. Null: the row's own, or sure. */
  short_at: number | null
}

export type Conversation = {
  id: string
  /** In my list (`out` null) or why not. `at`: the table clock at which this was taken as so (@@@two-orders). */
  listed: { v: string; out: OutReason | null; at: number } | null
  chat: At<string, ChatFacts> | null
  peer_user_id: string | null
  settings_v: number
  seat: { [K in keyof Omit<SeatFacts, 'settings_version'>]?: At<string, SeatFacts[K]> } & { settings_version: number }
  mine: Mine
  base: Base | null
  tail: readonly TailMessage[]
  /** @@@announced - the messages a push announced to me, by id: their seq. Only a push adds one; beyond the tail's length
   * the oldest are let go (`announcedOnce`). */
  announced: Readonly<Record<string, number>>
  /** Table clock: when the last read that answered it was sent; when a whole row was pushed; from when it is in doubt. */
  readAt: number
  pushedAt: number
  doubtAt: number
  /** From when a read must answer for it even though it is not in my list: it may have joined. */
  soughtAt: number
  /** Whether I may still read its messages, when that had to be asked (access.ts). */
  readable: { at: number; value: boolean } | null
  /** When a read that answered for it was last taken as saying it is not in my list, listed before or not (@@@two-orders).
   * For that order alone: why it is out, and at which number, is `listed`'s. Of this run only. */
  absentAt?: number
}

export const emptyConversation = (id: string): Conversation => ({
  id, listed: null, chat: null, peer_user_id: null, settings_v: 0, seat: { settings_version: 0 }, mine: {}, base: null, tail: [],
  announced: {}, readAt: 0, pushedAt: 0, doubtAt: 0, soughtAt: 0, readable: null,
})

/** As loaded from disk: the clock started over, so nothing in it is later than a read of this run. A setting whose write
 * was still out is as the server has it; how far I read is a fact of mine and stays (readWriter pushes it). */
export const forgetClock = (c: Conversation): Conversation => ({
  ...c, announced: c.announced ?? {}, mine: c.mine.read === undefined ? {} : { read: c.mine.read }, readAt: 0, pushedAt: 0, doubtAt: 0, soughtAt: 0, readable: null, listed: c.listed && { ...c.listed, at: 0 }, absentAt: undefined,
  base: c.base && { ...c.base, at: 0 }, tail: c.tail.map(m => ({ ...m, at: 0 })),
})

/** Whether what is on disk is a cell this build wrote. */
export const isStoredConversation = (value: unknown): value is Conversation => {
  const c = value as Partial<Conversation> | null
  return typeof c === 'object' && typeof c?.id === 'string' && Array.isArray(c.tail) && typeof c.settings_v === 'number'
    && typeof c.seat === 'object' && typeof c.mine === 'object' && (c.base === null || c.base?.short_at !== undefined)
}

/** Decimal strings (Postgres bigint) compared as integers. */
export const compareVersion = (a: string, b: string): number => {
  const left = BigInt(a), right = BigInt(b)
  return left < right ? -1 : left > right ? 1 : 0
}
const raise = <T>(held: At<string, T> | null | undefined, v: string, value: T): At<string, T> =>
  held && compareVersion(held.v, v) > 0 ? held : { v, value }

export const isListed = (c: Conversation | undefined): boolean => !!c?.listed && c.listed.out === null

// ── Last message and unread ────────────────────────────────────────────────

/** The base row does not know this message yet. */
const uncounted = (base: Base | null, m: TailMessage): boolean =>
  !base || (m.head_seq === null ? m.seq > base.latest_seq : m.head_seq > base.head_seq)
/** My message to an agent shows in the list once the agent has taken it: announced then, with the seq it always had. */
const takenLate = (base: Base | null, m: TailMessage): boolean =>
  !!base && m.mine && m.head_seq === null && m.at > base.at && m.seq > (base.preview?.seq ?? 0)
const keep = (base: Base | null, tail: readonly TailMessage[]): readonly TailMessage[] =>
  tail.filter(m => uncounted(base, m) || takenLate(base, m))

const NONE: Unread = { first_unread: null, calls: 0, first_call: null, latest_call: null }

/**
 * What is left of the base's unread once read to `read`. Not read to its end, the row keeps its first unread (a jump to
 * it skips nothing). `exact` false: what is left only the server knows, so the row is to be read: how many of the calls,
 * or, when its last message is mine, whether anything of the others' is.
 */
function left(base: Base | null, read: number): { unread: Unread; exact: boolean } {
  if (!base?.first_unread) return { unread: NONE, exact: true }
  const { first_unread, calls, first_call, latest_call } = base
  // latest_seq also counts whispers between others, so the end of what I can see is the last thing the row names.
  const end = Math.max(base.preview?.seq ?? 0, latest_call?.seq ?? 0, first_unread.seq)
  if (read >= end) return { unread: NONE, exact: true }
  return { unread: { first_unread, calls, first_call, latest_call }, exact: read < first_unread.seq || (calls === 0 && !base.preview_mine) }
}

const unreadByMe = (base: Base | null, m: TailMessage, read: number): boolean => !m.mine && m.seq > read && uncounted(base, m)
/** A call of a send not counted yet: with calls in the base, it may be a later file of one of them. */
const ofAnotherSend = (m: TailMessage, sends: ReadonlySet<string>): boolean => !!m.call && m.send_group_id !== null && !sends.has(m.send_group_id)

/** One more message of the others' that I have not read. Files sent at once are one call, as the server counts them:
 * `sends` holds the sends already counted. */
function counted(unread: Unread, m: TailMessage, sends: Set<string>): Unread {
  const here = { message_id: m.id, seq: m.seq }
  const earlier = (held: ChatMessagePosition | null) => !held || m.seq < held.seq ? here : held
  const first_unread = earlier(unread.first_unread)
  if (!m.call) return { ...unread, first_unread }
  const again = m.send_group_id !== null && sends.has(m.send_group_id)
  if (m.send_group_id !== null) sends.add(m.send_group_id)
  return {
    first_unread, calls: unread.calls + (again ? 0 : 1),
    first_call: m.call === 'explicit' ? earlier(unread.first_call) : unread.first_call,
    latest_call: m.preview && m.seq > (unread.latest_call?.seq ?? 0) ? m.preview : unread.latest_call,
  }
}

const readByServer = (c: Pick<Conversation, 'seat'>): number => c.seat.read?.value.seq ?? 0
/** How far I have read: here, or as the server knows. */
export const readTo = (c: Pick<Conversation, 'seat' | 'mine'>): number => Math.max(readByServer(c), c.mine.read ?? 0)

/**
 * What the row shows: the base as far as it is unread, and the messages announced after it. `exact`: only then need the
 * server not be asked what is left, whatever made it unsure (`left`, `short_at`): the one test, and cells.ts's one read. Of what
 * the server knows I read, since until it knows more a read could not say more.
 */
export function lineOf(c: Pick<Conversation, 'base' | 'tail' | 'seat' | 'mine'>): Unread & { preview: Preview | null; latest_seq: number; exact: boolean } {
  const { base, tail } = c
  const read = readTo(c)
  const rest = left(base, read)
  let unread = rest.unread, preview = base?.preview ?? null, latest = base?.latest_seq ?? 0
  // A send the base already counted (its latest call) is not counted again for its files that came after it. A file of
  // another send, while the base still counts calls, may belong to one of them (a whisper, a direct message, an older
  // send): the row cannot tell, so it is counted and read again.
  const sends = new Set<string>()
  const counting = unread.latest_call?.send_group_id
  if (typeof counting === 'string') sends.add(counting)
  let unsure = false
  for (const m of tail) {
    latest = Math.max(latest, m.seq)
    if (!m.whisper && m.preview && m.seq > (preview?.seq ?? 0)) preview = m.preview
    if (!unreadByMe(base, m, read)) continue
    unsure ||= rest.unread.calls > 0 && ofAnotherSend(m, sends)
    unread = counted(unread, m, sends)
  }
  const known = readByServer(c), short = base?.short_at ?? null
  return { ...unread, preview, latest_seq: latest, exact: !unsure && left(base, known).exact && (short === null || known <= short) }
}

/** A tail this long is taken into the base: an older row cannot replace it any more. */
const TAIL = 64

function folded(c: Conversation): Conversation {
  if (c.tail.length <= TAIL) return c
  const old = c.tail.slice(0, TAIL / 2)
  // Not in my list: nothing to add them to. The row that lists it later is newer than all of these.
  if (!c.base) return { ...c, tail: c.tail.slice(TAIL / 2) }
  const line = lineOf({ ...c, mine: {}, tail: old })
  if (!line.exact) return c
  const { first_unread, calls, first_call, latest_call, preview, latest_seq } = line
  const preview_mine = old.find(m => m.id === preview?.id)?.mine ?? c.base.preview_mine
  const base: Base = { ...c.base, preview_mine, first_unread, calls, first_call, latest_call, preview, latest_seq,
    head_seq: Math.max(c.base.head_seq, ...old.map(m => m.head_seq ?? 0)) }
  return { ...c, base, tail: keep(base, c.tail.slice(TAIL / 2)) }
}

/**
 * @@@announced - whether a push of this message is the first: then it is noted. In any order: a later message announced
 * first does not silence an earlier one. One already read (on another device) is announced too, once: an App package
 * shared in it is still taken in. Beyond the tail's length the oldest noted are let go.
 */
export function announcedOnce(c: Conversation, m: NewMessage): Conversation | null {
  if (c.announced[m.id] !== undefined) return null
  const kept = Object.entries({ ...c.announced, [m.id]: m.seq }).sort((a, b) => b[1] - a[1]).slice(0, TAIL)
  return { ...c, announced: Object.fromEntries(kept) }
}

/** My pin and my mute as they show. */
export const settingsOf = (c: Conversation): { is_pinned: boolean; notification_level: NotificationLevel } => ({
  is_pinned: c.mine.is_pinned?.value ?? c.seat.is_pinned?.value ?? false,
  notification_level: c.mine.notification_level?.value ?? c.seat.notification_level?.value ?? 'all',
})

// ── Writes ─────────────────────────────────────────────────────────────────

const chatOrder = (chat: ChatFacts, listV: string, headSeq: number | null): string => chat.kind === 'dm' ? listV : String(headSeq ?? 0)

/** Rows are whole moments of the server, so any one number that differs says which is the later. */
function isOlder(row: ListRow, base: Base): boolean {
  const byHead = (row.head_seq ?? 0) - base.head_seq || row.latest_seq - base.latest_seq
  return byHead !== 0 ? byHead < 0 : compareVersion(row.list_v, base.list_v) < 0
}

/** The seat moved: what of mine it now says itself is let go. */
function settled(c: Conversation): Conversation {
  const { is_pinned, notification_level, read } = c.mine
  const known = (held: { until: number | null } | undefined) => !held || (held.until !== null && c.seat.settings_version >= held.until)
  const mine: Mine = {
    ...(known(is_pinned) ? {} : { is_pinned }), ...(known(notification_level) ? {} : { notification_level }),
    ...(read === undefined || readByServer(c) >= read ? {} : { read }),
  }
  return { ...c, mine }
}

/**
 * @@@read-since - the row was written before the server knew how far I have read, and how many it counts are left only it
 * could say. What I read since is not counted again: its unread stays what it is here, with the messages that came here.
 * Where that is none, the last call and the last message the row names show at once if they are after what I read: one
 * of them is there for certain, and only how many waits for the server.
 */
function readSince(c: Conversation, row: Base, known: number): Base {
  const read = readTo(c)
  if (!c.base || known >= read || left(row, read).exact) return row
  const { latest_seq, first_unread, calls, first_call, latest_call } = lineOf({ ...c, tail: c.tail.filter(m => !uncounted(row, m)) })
  const here: Unread = { first_unread, calls, first_call, latest_call }
  const sure = latest_seq >= row.latest_seq && left(c.base, read).exact && c.base.short_at === null
  return { ...row, ...(sure ? here : named(row, read).filter(m => m.call ? calls === 0 : !first_unread).reduce((unread, m) => counted(unread, m, new Set()), here)), short_at: sure ? null : known }
}

/** The last message and the last call a row names, if I have not read them. */
function named({ preview, preview_mine, first_call, latest_call }: Base, read: number): TailMessage[] {
  const as = (last: Preview, call: TailMessage['call']): TailMessage =>
    ({ id: last.id, seq: last.seq, head_seq: null, mine: false, call, whisper: false, send_group_id: null, preview: last, at: 0 })
  return [
    ...(preview && !preview_mine && preview.seq > read ? [as(preview, null)] : []),
    ...(latest_call && latest_call.seq > read ? [as(latest_call, first_call && first_call.seq > read ? 'explicit' : 'peer')] : []),
  ]
}

/**
 * @@@two-orders - which of two words on whether it is in my list is the later, told only two ways: two that carry its
 * list number, by the number; and a read sent after a word was taken, whose answer was read later than that word. The
 * clocks at which two reads were sent say nothing of each other: one sent first may be answered from a later moment. A
 * read that is neither is no word on it, either way (a row that would list it, a lack that would take it out): what is
 * held stays, and it is read again, by id, once. The second order holds while the server answers from one committed view.
 */
type ListWord = 'taken' | 'kept' | 'unsure'
/** Whether a row lists it. `sent`: when its read went out, null for one that was pushed. `notListedAt`: when a whole list
 * last was taken, for one I never listed (that list lacked it). */
function listWord(c: Conversation, v: string, sent: number | null, notListedAt: number): ListWord {
  const held = c.listed
  const order = held ? compareVersion(v, held.v) : 1
  if (order < 0) return 'kept'
  // Pushed: by the number. A read that lacked it gave no number of its own, so at the same number a push lists it.
  if (sent === null) return order > 0 || held!.out === 'unlisted' ? 'taken' : 'kept'
  // Listed: by the number; the same one says nothing new.
  if (held?.out === null) return order > 0 ? 'taken' : 'kept'
  // Out by the server's word: only past its number. Then, as for any not in my list, only a read sent after the last
  // lack was taken: a lack has no number, so a higher one says nothing of it.
  if (held && held.out !== 'unlisted' && order === 0) return 'kept'
  return sent > Math.max(c.absentAt ?? 0, held ? 0 : notListedAt) ? 'taken' : 'unsure'
}

/** A whole row: `sent` is the clock at which its read went out, null for one that was pushed. */
export function withRow(c: Conversation, row: ListRow, sent: number | null, now: number, viewerId: string, notListedAt = 0): Conversation {
  const { list_v: v, seat } = row
  const word = listWord(c, v, sent, notListedAt)
  const base: Base = c.base && isOlder(row, c.base) ? c.base : readSince(c, {
    head_seq: row.head_seq ?? 0, latest_seq: row.latest_seq, list_v: v, preview: row.preview,
    preview_mine: row.preview?.sender_user_id === viewerId, at: now,
    first_unread: row.first_unread, calls: row.calls, first_call: row.first_call, latest_call: row.latest_call, short_at: null,
  }, seat.read.seq)
  return settled({
    ...c,
    listed: word === 'taken' ? { v, out: null, at: now } : c.listed,
    ...(word === 'unsure' ? { doubtAt: now, soughtAt: now } : {}),
    chat: raise(c.chat, chatOrder(row.chat, v, row.head_seq), row.chat),
    peer_user_id: row.peer_user_id ?? c.peer_user_id,
    settings_v: Math.max(c.settings_v, row.settings_v ?? 0),
    seat: {
      role: raise(c.seat.role, v, seat.role), is_pinned: raise(c.seat.is_pinned, v, seat.is_pinned),
      notification_level: raise(c.seat.notification_level, v, seat.notification_level),
      read: raise(c.seat.read, v, seat.read), activity: raise(c.seat.activity, v, seat.activity),
      settings_version: Math.max(c.seat.settings_version, seat.settings_version),
    },
    base, tail: keep(base, c.tail),
    readAt: sent === null ? c.readAt : Math.max(c.readAt, sent),
    pushedAt: sent === null ? now : c.pushedAt,
  })
}

/** A group's or topic's shared half from its head channel. Its messages come as their own events. */
export const withChat = (c: Conversation, chat: ChatFacts, headSeq: number): Conversation =>
  ({ ...c, chat: raise(c.chat, String(headSeq), chat) })

/** `said`: the server announced it, so its words are the server's. */
export function withMessage(c: Conversation, m: NewMessage, now: number, said = true): Conversation {
  const held = c.tail.find(other => other.seq === m.seq)
  const next: TailMessage = held
    ? { ...held, mine: held.mine || m.mine, call: held.call === 'explicit' || !m.call ? held.call : m.call, head_seq: held.head_seq ?? m.head_seq, preview: said && m.preview ? m.preview : held.preview }
    : { ...m, at: now }
  const tail = [...c.tail.filter(other => other !== held), next].sort((a, b) => a.seq - b.seq)
  return folded({ ...c, tail: keep(c.base, tail) })
}

export function withSeat(c: Conversation, v: string, change: Partial<SeatFacts>): Conversation {
  const { settings_version = 0, ...parts } = change
  const seat = { ...c.seat, settings_version: Math.max(c.seat.settings_version, settings_version) }
  for (const [key, value] of Object.entries(parts)) Object.assign(seat, { [key]: raise(seat[key as keyof typeof parts], v, value) })
  return settled({ ...c, seat })
}

/** I set it here: shown from now on. */
export const withSetting = (c: Conversation, set: Setting): Conversation => ({ ...c, mine: { ...c.mine,
  ...('is_pinned' in set ? { is_pinned: { value: set.is_pinned, by: set, until: null } }
    : { notification_level: { value: set.notification_level, by: set, until: null } }) } })

/** The write of `set` ended: as settings version `until`, or not at all (null). One I set after it is not its to end. */
export function withSettingEnded(c: Conversation, set: Setting, until: number | null): Conversation {
  const key = 'is_pinned' in set ? 'is_pinned' : 'notification_level'
  const held = c.mine[key]
  if (held?.by !== set) return c
  return settled({ ...c, mine: { ...c.mine, [key]: until === null ? undefined : { ...held, until } } })
}

/** I read it here up to `seq`. */
export const withRead = (c: Conversation, seq: number): Conversation => seq > readTo(c) ? { ...c, mine: { ...c.mine, read: seq } } : c

/** The server said why it left my list; `v` null: in answer to my own leaving or archiving, so later than what I hold. */
export const withOut = (c: Conversation, v: string | null, out: OutReason, now: number): Conversation =>
  v !== null && c.listed && compareVersion(c.listed.v, v) >= 0 ? c : { ...c, listed: { v: v ?? c.listed?.v ?? '0', out, at: now } }

/** A read sent at `sent` that answers for this conversation did not list it (@@@two-orders). Sent after what is held was
 * taken: not in my list as of now, out for no reason the server gave if it was listed. Sent before: listed, it stays but
 * is in doubt, read again by id; out, nothing new. */
export function withoutRow(c: Conversation, sent: number, now: number): Conversation {
  const next = { ...c, readAt: Math.max(c.readAt, sent) }
  if (c.listed && c.listed.at > sent) return c.listed.out === null ? { ...next, doubtAt: now, soughtAt: now } : next
  return { ...next, absentAt: now, listed: c.listed && (c.listed.out === null ? { ...c.listed, out: 'unlisted', at: now } : c.listed) }
}
