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
  announcedOnce, compareVersion, emptyConversation, forgetClock, isListed, lineOf, withChat, withMessage, withOut, withRead, withRow, withSeat,
  withSetting, withSettingEnded, withoutRow,
  type ChatFacts, type Conversation, type ListRow, type NewMessage, type OutReason, type SeatFacts, type Setting,
} from '@gugu/core/shared/chat-list/conversation'

/** A fact with no channel numbers of its own: a person, an alias, a roster. `v`: its version, where the server has one. */
type Fact = { value: unknown; v: string | null; at: number; /** A version announced without its value, and when. */ owed: { v: string; at: number } | null }

export type Change =
  | { kind: 'stood'; channel: string }
  | { kind: 'dropped'; channel: string }
  /** An answer of my_list. `asked` null: my whole list, so a conversation it lacks is not in it. */
  | { kind: 'read'; asked: readonly string[] | null; rows: readonly ListRow[]; sent: number }
  | { kind: 'row'; row: ListRow }
  | { kind: 'chat'; id: string; head_seq: number; chat: ChatFacts }
  | { kind: 'message'; id: string; message: NewMessage }
  /** One that announces nothing: mine, as the server took it, or my agent's for me. */
  | { kind: 'quiet'; id: string; message: NewMessage }
  /** One I just made, joined or opened: in my list until the server says otherwise. Its `joined` brings the row (@@@joined). */
  | { kind: 'opened'; row: ListRow }
  | { kind: 'seat'; id: string; list_v: string; seat: Partial<SeatFacts> }
  /** `list_v` null: my own leaving or archiving was answered. */
  | { kind: 'out'; id: string; list_v: string | null; reason: OutReason }
  /** What I did here (@@@mine): a pin or a mute, how its write ended, and how far I read. */
  | { kind: 'set'; id: string; set: Setting }
  | { kind: 'set-ended'; id: string; set: Setting; settings_version: number | null }
  | { kind: 'read-here'; id: string; seq: number }
  /** A group's or topic's row changed and its value did not come: a row I list is read, unless it is as of it. */
  | { kind: 'doubt'; id: string; head_seq: number }
  /** Read these whether I list them or not: one joined without its row, or an event about them was refused. */
  | { kind: 'sought'; ids: readonly string[]; list_v?: string }
  | { kind: 'head'; group: string; head_seq: number }
  | { kind: 'readable'; id: string; value: boolean; sent: number }
  | { kind: 'fact'; key: string; value: unknown; v?: string; sent?: number }
  | { kind: 'fact-owed'; key: string; v: string }

/** How each kind of change is written. */
type Writers = { [K in Change['kind']]: (change: Extract<Change, { kind: K }>) => void }

export type CellTable = ReturnType<typeof createCellTable>

/** `onGap`: a group's head numbers skipped something, so what it said meanwhile is not known. */
export function createCellTable(viewerId: string, onGap: (group: string) => void = () => undefined) {
  let clock = 0
  /** When the last whole list taken was sent, and when it was taken (@@@two-orders). */
  let wholeAt = 0
  let wholeTakenAt = 0
  const conversations = new Map<string, Conversation>()
  const facts = new Map<string, Fact>()
  /** Channels standing now, and since when. */
  const stood = new Map<string, number>()
  /** The unbroken run of head numbers known for a group since its channel stood. */
  const runs = new Map<string, { from: number; to: number }>()
  const listeners = new Set<(keys: ReadonlySet<string>) => void>()
  const mine = userChannel(viewerId)
  /** What the write under way has changed. */
  let touched = new Set<string>()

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

  // Derived only: keep the table's iteration order (and thus the same read batches), not the order debts arose.
  // A new debt or a channel change invalidates the index; ordinary writes check just their own conversation.
  const needsRead = (c: Conversation): boolean => c.soughtAt > c.readAt || (isListed(c) && standing(c) && !isCurrent(c))
  let pending: Set<string> | undefined
  function pendingIds(): string[] {
    pending ??= new Set([...conversations.values()].filter(needsRead).map(c => c.id))
    return [...pending]
  }

  const update = (id: string, next: (c: Conversation) => Conversation): void => {
    const c = next(conversations.get(id) ?? emptyConversation(id))
    conversations.set(id, c)
    if (pending) {
      if (!needsRead(c)) pending.delete(id)
      else if (!pending.has(id)) pending = undefined
    }
    touched.add(id)
  }
  const doubt = (ids: Iterable<string>): void => { for (const id of ids) update(id, c => ({ ...c, doubtAt: clock })) }
  const ofGroup = (group: string): string[] => [...conversations.values()].filter(c => isListed(c) && groupOf(c) === group).map(c => c.id)

  /** My whole list came: where each group's head numbers go on from. One that begins after the row skipped something. */
  function startRuns(rows: readonly ListRow[]): void {
    for (const row of rows) if (row.chat.kind === 'group') {
      const channel = headChannel(row.id), run = runs.get(channel), at = row.head_seq ?? 0
      if (run && at < run.from - 1) doubt(ofGroup(row.id))
      else runs.set(channel, { from: run?.from ?? at, to: Math.max(run?.to ?? at, at) })
    }
  }

  const writers: Writers = {
    stood({ channel }) { stood.set(channel, clock); runs.delete(channel); pending = undefined },
    dropped({ channel }) { stood.delete(channel); pending = undefined },
    read({ asked, rows, sent }) {
      // A whole list sent before one already written says nothing that one did not: dropped whole, not a row of it.
      if (!asked && sent < wholeAt) return
      const answered = new Set(rows.map(row => row.id))
      for (const row of rows) update(row.id, c => withRow(c, row, sent, clock, viewerId, wholeTakenAt))
      for (const id of asked ?? [...conversations.keys()]) if (!answered.has(id)) update(id, c => withoutRow(c, sent, clock))
      if (asked) return
      wholeAt = sent
      wholeTakenAt = clock
      startRuns(rows)
    },
    row({ row }) { update(row.id, c => withRow(c, row, null, clock, viewerId)) },
    chat({ id, chat, head_seq }) { if (conversations.has(id)) update(id, c => withChat(c, chat, head_seq)) },
    // A topic I have no seat in is kept to its last messages too: the event that lists it may come after them.
    message({ id, message }) { update(id, c => withMessage(c, message, clock)) },
    quiet({ id, message }) { update(id, c => withMessage(c, message, clock, false)) },
    opened({ row }) {
      update(row.id, c => isListed(c) ? c : { ...withRow(c, row, null, clock, viewerId), listed: { v: c.listed?.v ?? row.list_v, out: null, at: clock } })
    },
    seat({ id, list_v, seat }) { update(id, c => withSeat(c, list_v, seat)) },
    out({ id, list_v, reason }) { update(id, c => withOut(c, list_v, reason, clock)) },
    set({ id, set }) { if (conversations.has(id)) update(id, c => withSetting(c, set)) },
    'set-ended'({ id, set, settings_version }) { if (conversations.has(id)) update(id, c => withSettingEnded(c, set, settings_version)) },
    'read-here'({ id, seq }) { if (conversations.has(id)) update(id, c => withRead(c, seq)) },
    // Kept for one I do not list too: its row may be on its way, older than this.
    doubt({ id, head_seq }) { if ((conversations.get(id)?.base?.head_seq ?? -1) < head_seq) doubt([id]) },
    sought({ ids, list_v }) {
      for (const id of ids) {
        const held = conversations.get(id)?.listed
        if (!held || !list_v || compareVersion(held.v, list_v) < 0) update(id, c => ({ ...c, doubtAt: clock, soughtAt: clock }))
      }
    },
    head({ group, head_seq: n }) {
      const channel = headChannel(group), run = runs.get(channel)
      if (run && n > run.to + 1) { doubt(ofGroup(group)); onGap(group) }
      if (!run || n > run.to) runs.set(channel, { from: run?.from ?? n, to: n })
    },
    readable({ id, value, sent }) { update(id, c => ({ ...c, readable: { at: sent, value } })) },
    fact({ key, value, v = null, sent: at = clock }) {
      const held = facts.get(key)
      if (held && (held.v !== null && v !== null ? compareVersion(v, held.v) < 0 : at < held.at)) return
      facts.set(key, { value, v, at, owed: held?.owed ?? null })
      touched.add(key)
    },
    'fact-owed'({ key, v }) {
      // Kept also for a key nobody has read yet: its first read may be out already, with an older version.
      const held = facts.get(key) ?? { value: undefined, v: null, at: 0, owed: null }
      if (held.owed !== null && compareVersion(held.owed.v, v) >= 0) return
      facts.set(key, { ...held, owed: { v, at: clock } })
      touched.add(key)
    },
  }
  const apply = <K extends Change['kind']>(change: Extract<Change, { kind: K }>): void => writers[change.kind as K](change)

  return {
    /** The clock a read takes with it as `sent`, its own: of two reads the one that went out later wins. */
    send: (): number => clock += 1,
    /** The one write. Answers which of the messages in it are announced for the first time (@@@announced). */
    write(changes: readonly Change[]): Array<{ id: string; message: NewMessage }> {
      const rings: Array<{ id: string; message: NewMessage }> = []
      touched = new Set()
      for (const change of changes) {
        clock += 1
        if (change.kind === 'message') {
          const { id, message } = change
          apply(change)
          const noted = announcedOnce(conversations.get(id)!, message)
          if (!noted) continue
          conversations.set(id, noted)
          rings.push({ id, message })
        } else apply(change)
      }
      const keys = touched
      for (const listener of listeners) listener(keys)
      return rings
    },
    /** What was stored on disk: old cells until they are read; a fact with the version it was read at and the one owed past it. */
    restore(stored: readonly Conversation[], known: ReadonlyMap<string, { value: unknown; v?: string; owed?: string }> = new Map()): void {
      pending = undefined
      for (const c of stored) if (!conversations.has(c.id)) conversations.set(c.id, forgetClock(c))
      for (const [key, { value, v, owed }] of known) if (!facts.has(key)) facts.set(key, { value, v: v ?? null, at: 0, owed: owed ? { v: owed, at: 0 } : null })
    },
    subscribe(listener: (keys: ReadonlySet<string>) => void): () => void {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    get: (id: string): Conversation | undefined => conversations.get(id),
    all: (): Conversation[] => [...conversations.values()],
    listed: (): Conversation[] => [...conversations.values()].filter(isListed),
    fact: (key: string): unknown => facts.get(key)?.value,
    /** The newest version announced for it and not read yet, if any. */
    owedVersion: (key: string): string | null => facts.get(key)?.owed?.v ?? null,
    /** Restored rows can be drawn before the first whole answer. Only a full read covers newly joined groups. */
    hasWholeList: (): boolean => wholeTakenAt > 0 && wholeAt >= (stood.get(mine) ?? 0),
    isCurrent: (id: string): boolean => { const c = conversations.get(id); return !!c && isCurrent(c) },
    /** When this channel last stood, if it stands. */
    stoodAt: (channel: string): number | undefined => stood.get(channel),
    /** Read or pushed at `since` or later, and as new as the last version announced. */
    factIsCurrent(key: string, since: number): boolean {
      const held = facts.get(key)
      if (!held || held.value === undefined || held.at < since) return false
      const { owed } = held
      return owed === null || (held.v !== null ? compareVersion(held.v, owed.v) >= 0 : held.at >= owed.at)
    },
    /** Of these, the conversations a read could not order (or that may have joined): each to be read by id. Whether the
     * whole list is owed is no matter of theirs. */
    unsettled: (ids: readonly string[] = pendingIds()): string[] => ids.filter(id => { const c = conversations.get(id); return !!c && c.soughtAt > c.readAt }),
    /**
     * What my list still owes the server, over channels that stand: the whole list once when my own channel stood again;
     * otherwise the conversations that are old or in doubt.
     */
    owed(): 'all' | string[] {
      if (!stood.has(mine)) return []
      if (wholeAt < stood.get(mine)!) return 'all'
      return pendingIds()
    },
  }
}
