/**
 * @@@cells - the one table the list, the rosters and the names are drawn from, and the one way to write it.
 *
 * A cell is empty, old, current or gone. It is current only if it was read, or pushed whole, since the channel that
 * carries its changes last stood; a channel that drops makes its cells old, and nothing else does. The table does no
 * I/O: `owed` says what is to be read now, and listRead.ts reads it.
 *
 * `clock` counts writes. A read takes the clock when it goes out, so an answer never undoes what arrived meanwhile.
 */
import { headChannel, userChannel } from '../chatChannelNames'
import {
  compareVersion, emptyConversation, forgetClock, isListed, lineOf, withChat, withMessage, withOut, withRow, withSeat, withoutRow,
  type ChatFacts, type Conversation, type ListRow, type NewMessage, type OutReason, type SeatFacts,
} from './conversation'

/** A fact with no channel numbers of its own: a person, an alias, a roster. `v`: its version, where the server has one. */
type Fact = { value: unknown; v: string | null; at: number; /** A version announced without its value. */ owedV: string | null }

export type Change =
  | { kind: 'stood' | 'dropped'; channel: string }
  /** An answer of my_list. `asked` null: my whole list, so a conversation it lacks is not in it. */
  | { kind: 'read'; asked: readonly string[] | null; rows: readonly ListRow[]; sent: number }
  | { kind: 'row'; row: ListRow }
  | { kind: 'chat'; id: string; head_seq: number; chat: ChatFacts }
  | { kind: 'message'; id: string; message: NewMessage }
  | { kind: 'seat'; id: string; list_v: string; seat: Partial<SeatFacts> }
  | { kind: 'out'; id: string; list_v: string; reason: OutReason }
  /** A group's or topic's row changed and its value did not come: a row I list is read, unless it is as of it. */
  | { kind: 'doubt'; id: string; head_seq: number }
  /** Read these whether I list them or not: one joined without its row, or an event about them was refused. */
  | { kind: 'sought'; ids: readonly string[]; list_v?: string }
  | { kind: 'head'; group: string; head_seq: number }
  | { kind: 'readable'; id: string; value: boolean; sent: number }
  | { kind: 'fact'; key: string; value: unknown; v?: string; sent?: number }
  | { kind: 'fact-owed'; key: string; v: string }

export type CellTable = ReturnType<typeof createCellTable>

export function createCellTable(viewerId: string) {
  let clock = 0
  let wholeAt = 0
  const conversations = new Map<string, Conversation>()
  const facts = new Map<string, Fact>()
  /** Channels standing now, and since when. */
  const stood = new Map<string, number>()
  /** The unbroken run of head numbers known for a group since its channel stood. */
  const runs = new Map<string, { from: number; to: number }>()
  const listeners = new Set<(keys: ReadonlySet<string>) => void>()
  const mine = userChannel(viewerId)

  const groupOf = (c: Conversation): string | null => {
    const chat = c.chat?.value
    return chat?.kind === 'group' ? c.id : chat?.kind === 'topic' ? chat.source_chat_id : null
  }
  const channelsOf = (c: Conversation): string[] => {
    const group = groupOf(c)
    return group ? [mine, headChannel(group)] : [mine]
  }
  const standing = (c: Conversation): boolean => channelsOf(c).every(channel => stood.has(channel))
  const isCurrent = (c: Conversation): boolean => standing(c) && c.readAt >= c.doubtAt && lineOf(c).exact
    && channelsOf(c).every(channel => Math.max(c.readAt, c.pushedAt) >= stood.get(channel)!)

  function apply(change: Change, touched: Set<string>): void {
    const update = (id: string, next: (c: Conversation) => Conversation) => {
      conversations.set(id, next(conversations.get(id) ?? emptyConversation(id)))
      touched.add(id)
    }
    const doubt = (ids: Iterable<string>) => { for (const id of ids) update(id, c => ({ ...c, doubtAt: clock })) }
    const ofGroup = (group: string) => [...conversations.values()].filter(c => isListed(c) && groupOf(c) === group).map(c => c.id)
    switch (change.kind) {
      case 'stood':
        stood.set(change.channel, clock)
        runs.delete(change.channel)
        return
      case 'dropped':
        stood.delete(change.channel)
        return
      case 'read': {
        const { asked, rows, sent } = change
        const answered = new Set(rows.map(row => row.id))
        for (const row of rows) update(row.id, c => withRow(c, row, sent, clock, viewerId))
        for (const id of asked ?? [...conversations.keys()]) if (!answered.has(id)) update(id, c => withoutRow(c, sent))
        if (asked) return
        wholeAt = Math.max(wholeAt, sent)
        for (const row of rows) if (row.chat.kind === 'group') {
          const channel = headChannel(row.id), run = runs.get(channel), at = row.head_seq ?? 0
          if (run && at < run.from - 1) doubt(ofGroup(row.id))
          else runs.set(channel, { from: run?.from ?? at, to: Math.max(run?.to ?? at, at) })
        }
        return
      }
      case 'row': return update(change.row.id, c => withRow(c, change.row, null, clock, viewerId))
      case 'chat': return conversations.has(change.id) ? update(change.id, c => withChat(c, change.chat, change.head_seq)) : undefined
      // A topic I have no seat in is kept to its last messages too: the event that lists it may come after them.
      case 'message': return update(change.id, c => withMessage(c, change.message, clock))
      case 'seat': return update(change.id, c => withSeat(c, change.list_v, change.seat))
      case 'out': return update(change.id, c => withOut(c, change.list_v, change.reason, clock))
      // Kept for one I do not list too: its row may be on its way, older than this.
      case 'doubt': return (conversations.get(change.id)?.base?.head_seq ?? -1) >= change.head_seq ? undefined : doubt([change.id])
      case 'sought': {
        const { ids, list_v } = change
        for (const id of ids) {
          const held = conversations.get(id)?.listed
          if (!held || !list_v || compareVersion(held.v, list_v) < 0) update(id, c => ({ ...c, doubtAt: clock, soughtAt: clock }))
        }
        return
      }
      case 'head': {
        const channel = headChannel(change.group), run = runs.get(channel), n = change.head_seq
        if (run && n > run.to + 1) doubt(ofGroup(change.group))
        if (!run || n > run.to) runs.set(channel, { from: run?.from ?? n, to: n })
        return
      }
      case 'readable': return update(change.id, c => ({ ...c, readable: { at: change.sent, value: change.value } }))
      case 'fact': {
        const held = facts.get(change.key), v = change.v ?? null, at = change.sent ?? clock
        const older = held && (held.v !== null && v !== null ? compareVersion(v, held.v) < 0 : at < held.at)
        if (older) return
        facts.set(change.key, { value: change.value, v, at, owedV: held?.owedV ?? null })
        touched.add(change.key)
        return
      }
      case 'fact-owed': {
        // Kept also for a key nobody has read yet: its first read may be out already, with an older version.
        const held = facts.get(change.key) ?? { value: undefined, v: null, at: 0, owedV: null }
        if (held.owedV === null || compareVersion(held.owedV, change.v) < 0) facts.set(change.key, { ...held, owedV: change.v })
        touched.add(change.key)
      }
    }
  }

  return {
    /** The clock a read takes with it as `sent`, its own: of two reads the one that went out later wins. */
    send: (): number => clock += 1,
    /** The one write. Answers which of the messages in it are to be announced (@@@rung). */
    write(changes: readonly Change[]): Array<{ id: string; message: NewMessage; sameSend: boolean }> {
      const touched = new Set<string>(), rings: Array<{ id: string; message: NewMessage; sameSend: boolean }> = []
      for (const change of changes) {
        clock += 1
        if (change.kind === 'message') {
          const { id, message } = change, rung = conversations.get(id)?.rung
          apply(change, touched)
          if (rung && message.seq <= rung.seq) continue
          const sameSend = message.send_group_id !== null && message.send_group_id === rung?.send_group_id
          conversations.set(id, { ...conversations.get(id)!, rung: { seq: message.seq, send_group_id: message.send_group_id } })
          rings.push({ id, message, sameSend })
        } else apply(change, touched)
      }
      for (const listener of listeners) listener(touched)
      return rings
    },
    /** What was stored on disk: old cells until they are read. */
    restore(stored: readonly Conversation[]): void {
      for (const c of stored) if (!conversations.has(c.id)) conversations.set(c.id, forgetClock(c))
    },
    subscribe(listener: (keys: ReadonlySet<string>) => void): () => void {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    get: (id: string): Conversation | undefined => conversations.get(id),
    all: (): Conversation[] => [...conversations.values()],
    listed: (): Conversation[] => [...conversations.values()].filter(isListed),
    fact: (key: string): unknown => facts.get(key)?.value,
    isCurrent: (id: string): boolean => { const c = conversations.get(id); return !!c && isCurrent(c) },
    factIsCurrent(key: string, channel: string): boolean {
      const held = facts.get(key), since = stood.get(channel)
      return !!held && since !== undefined && held.at >= since && (held.owedV === null || (held.v !== null && compareVersion(held.v, held.owedV) >= 0))
    },
    /**
     * What my list still owes the server, over channels that stand: the whole list once when my own channel stood again;
     * otherwise the conversations that are old or in doubt.
     */
    owed(): 'all' | string[] {
      if (!stood.has(mine)) return []
      if (wholeAt < stood.get(mine)!) return 'all'
      return [...conversations.values()]
        .filter(c => isListed(c) ? standing(c) && !isCurrent(c) : c.soughtAt > c.readAt).map(c => c.id)
    },
  }
}
