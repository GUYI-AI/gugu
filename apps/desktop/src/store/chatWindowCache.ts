import type { MessageItem } from '@gugu/core/shared/types/chat'
import { mergeMessagesById } from '@gugu/core/shared/ui/messageListModels'
import { ChatHistoryWindow, type HistoryWindow } from './chatHistoryWindow'
import { trimToMessageWindow } from './chatMessageWindow'
import { moveSeats, type RosterSeat } from '../lib/sync/rosterSeats'

export type ConversationSnapshot = {
  messageWindow: HistoryWindow
  openSettled: boolean
  /** An open has answered for this observation (a retry's too): its snapshot holds the conversation, and what comes after
   * lands live. A failed open settles without it. */
  openCovered: boolean
  loading: boolean
  memberReadSeqs: Record<string, number>
  /** Where members joined, for those the server knows it of: a message at or below it is from before they came. */
  memberJoinSeqs: Record<string, number>
  activeThreadRootId: string | null
  threadMessages: MessageItem[]
  loadingThread: boolean
}
/** `passive`: a viewport that only looks (a preview) starts the conversation's reads only when nothing is local yet. */
export type ConversationViewport = { chatId?: string | null; passive?: boolean; owner?: ChatWindowCache; following?: boolean; window?: ChatHistoryWindow; snapshot?: ConversationSnapshot; shared?: ConversationSnapshot }
type Listener = (rows: MessageItem[]) => void
/** A seat of the account's roster: its join point and read where the server sends them (list_rosters' sixth and seventh). */
type HeldSeat = { user_id: string; joined_seq?: number | null; last_read_seq?: number }
const NO_SEED = Object.freeze({ memberReadSeqs: Object.freeze({}), memberJoinSeqs: Object.freeze({}) })

/** Account data and receipts are shared; each presenter owns its history range and navigation. */
export class ChatWindowCache extends Map<string, MessageItem[]> {
  /**
   * `rosterOf`: the roster version a conversation's line has its reads as of (conversationRoster). `account`: the newest
   * roster version the account has of it (rosterVersion), and who sits there as held, at its version (heldRoster).
   */
  constructor(private readonly accountId: string | null = null, private readonly isGroup: (id: string) => boolean = () => false,
    private readonly rosterOf: (id: string) => number | null = () => null,
    private readonly account: (id: string) => { known: number; held?: { v: number; seats: readonly HeldSeat[] } } = () => ({ known: -1 })) { super() }
  // Display only. Never feed a prior opening's reads into the new opening's monotone merge.
  private readonly readSeeds = new Map<string, Pick<ConversationSnapshot, 'memberReadSeqs' | 'memberJoinSeqs'>>()
  /** The roster version a closed window's seed is as of: its line's when it closed. */
  private readonly seedRosters = new Map<string, number>()
  /**
   * Seeds kept while the account's roster already carried each seat's join point and read (list_rosters' sixth and
   * seventh). One kept before a backend sent them may hold a seat whose join was never recorded (null) and that was taken
   * again since: a null join point on both sides is then no proof of the same seat, so such a seed is not followed.
   */
  private readonly seedsWithReads = new Set<string>()
  private forgetSeed(chatId: string): void { this.readSeeds.delete(chatId); this.seedRosters.delete(chatId); this.seedsWithReads.delete(chatId) }
  clearReadSeeds(): void { this.readSeeds.clear(); this.seedRosters.clear(); this.seedsWithReads.clear() }
  /**
   * A room's roster event (@@@roster-delta). A closed window's seed moves with its seats, so it opens again drawn with who
   * sits there now (their reads as of the event, never more); one it cannot carry on from (no seats, a skipped version)
   * leaves it unknown, and it goes. A conversation a line reads follows the event on its own.
   */
  rosterSaid(chatId: string, v: number, seats?: readonly RosterSeat[]): void {
    const seed = this.readSeeds.get(chatId), at = this.seedRosters.get(chatId)
    if (!seed || this.histories.get(chatId)?.stopReading || (at !== undefined && v <= at)) return
    const moved = (prev: Record<string, number>, value: (seat: RosterSeat) => number | null) => moveSeats(prev, seats!, this.accountId, seat => seat.left ? null : value(seat))
    // Every seat the event carries takes its read and join point from the event: a seat taken again starts over (@@@seed-seat).
    if (seats && at === v - 1) this.readSeeds.set(chatId, { memberReadSeqs: moved(seed.memberReadSeqs, seat => seat.last_read_seq), memberJoinSeqs: moved(seed.memberJoinSeqs, seat => seat.joined_seq) })
    else this.readSeeds.delete(chatId)
    this.seedRosters.set(chatId, v)
    this.publish(chatId)
  }
  /** The account's roster of a room moved (a whole read, a head event): a seed behind it, not yet replaced by this opening's line, follows it. */
  rosterMoved(chatId: string): void {
    const seed = this.readSeeds.get(chatId), at = this.seedRosters.get(chatId)
    if (!seed || at === undefined || this.histories.get(chatId)?.written) return
    const { known, held } = this.account(chatId)
    if (at >= known) return
    // @@@seed-seat - it becomes who sits at that version, seat by seat, with the roster's join point. The roster version
    // orders who sits, not how far they read: a read the line drew may be newer than the roster's, so a seat at the seed's
    // join point keeps the further of the two. That is safe for a rejoin at the same point too: nothing came between leaving
    // and coming back, so the old read is at most the join point, and nothing at or below it counts the seat. Any other join
    // point is a new seat and takes the roster's read. Seats without reads (a backend before roster reads) or not held at
    // that version: not drawn until the line writes.
    const seats = held?.v === known ? held.seats.filter(seat => seat.user_id !== this.accountId) : null
    if (this.seedsWithReads.has(chatId) && seats?.every(seat => seat.last_read_seq !== undefined && seat.joined_seq !== undefined)) {
      const read = (seat: HeldSeat) => seat.user_id in seed.memberReadSeqs && (seed.memberJoinSeqs[seat.user_id] ?? null) === seat.joined_seq
        ? Math.max(seed.memberReadSeqs[seat.user_id]!, seat.last_read_seq!) : seat.last_read_seq!
      this.readSeeds.set(chatId, {
        memberReadSeqs: Object.fromEntries(seats.map(seat => [seat.user_id, read(seat)])),
        memberJoinSeqs: Object.fromEntries(seats.flatMap(seat => seat.joined_seq == null ? [] : [[seat.user_id, seat.joined_seq]])),
      })
      this.seedRosters.set(chatId, known)
    }
    this.publish(chatId)
  }
  /** `written`: this opening's line has written its reads. */
  private readonly histories = new Map<string, { window: ChatHistoryWindow; stop: () => void; stopReading?: () => void; written?: boolean; receipts: Set<string>; peopleRead: Set<string>; view: ConversationSnapshot }>()
  private readonly listeners = new Map<string, Map<Listener, ConversationViewport>>()
  override set(chatId: string, rows: MessageItem[]): this {
    const merge = (previous: MessageItem[]) => mergeMessagesById(previous, rows, chatId)
    const history = this.getHistory(chatId)
    if (history) history.update(merge)
    else { super.set(chatId, trimToMessageWindow(merge(this.get(chatId) ?? []))); this.publish(chatId) }
    for (const viewport of this.listeners.get(chatId)?.values() ?? []) viewport.window?.update(merge)
    return this
  }
  update(chatId: string, updater: MessageItem[] | ((previous: MessageItem[]) => MessageItem[])): this {
    const previous = this.rows(chatId)
    const next = typeof updater === 'function' ? updater(previous) : mergeMessagesById(previous, updater, chatId)
    if (next === previous) return this
    const retained = new Set(next.map((row) => row.id))
    const before = new Map(previous.map((row) => [row.id, row]))
    const changed = next.filter((row) => before.get(row.id) !== row)
    const apply = (rows: MessageItem[]) => mergeMessagesById(rows.filter((row) => retained.has(row.id)), changed, chatId)
    const history = this.histories.get(chatId)?.window
    if (history) history.update(apply)
    else { super.set(chatId, trimToMessageWindow(next)); this.publish(chatId) }
    for (const viewport of this.listeners.get(chatId)?.values() ?? []) viewport.window?.update(apply)
    return this
  }
  /** Rows the tail left behind across a hole (@@@contiguous-window). Unlike a deletion, a reader keeps what it reads. */
  leaveBehind(chatId: string, ids: readonly string[]): void {
    const behind = new Set(ids)
    const history = this.getHistory(chatId)
    if (history) history.leaveBehind(behind)
    else if (this.rows(chatId).some(row => behind.has(row.id))) { super.set(chatId, this.rows(chatId).filter(row => !behind.has(row.id))); this.publish(chatId) }
    for (const viewport of this.listeners.get(chatId)?.values() ?? []) viewport.window?.leaveBehind(behind)
  }
  establishTail(chatId: string, rows: MessageItem[]): void {
    this.history(chatId).establishTail(rows)
    for (const viewport of this.listeners.get(chatId)?.values() ?? []) viewport.window?.establishTail(rows)
  }
  override delete(chatId: string): boolean {
    this.getHistory(chatId)?.reset(chatId)
    for (const viewport of this.listeners.get(chatId)?.values() ?? []) viewport.window?.reset(chatId)
    this.patchView(chatId, { activeThreadRootId: null, threadMessages: [], loadingThread: false, memberReadSeqs: {} })
    this.forgetSeed(chatId)
    const deleted = super.delete(chatId)
    if (deleted) this.publish(chatId)
    return deleted
  }
  override clear(): void {
    for (const id of [...this.keys()]) this.delete(id)
    super.clear()
  }
  isObserved(chatId: string): boolean { return (this.listeners.get(chatId)?.size ?? 0) > 0 }
  isFollowingTail(chatId: string): boolean { return [...this.listeners.get(chatId)?.values() ?? []].some((viewport) => viewport.following === true && viewport.window?.isFollowingTail()) }
  rows(chatId: string): MessageItem[] {
    let rows = this.get(chatId) ?? []
    for (const viewport of this.listeners.get(chatId)?.values() ?? []) rows = mergeMessagesById(viewport.window?.getSnapshot().messages ?? [], rows, chatId)
    return rows
  }
  readReceipts(chatId: string): Set<string> { return this.histories.get(chatId)!.receipts }
  /** Who was read for this opening (@@@departed-person): it ends with the last surface that shows the conversation. */
  peopleRead(chatId: string): Set<string> | null { return this.isObserved(chatId) ? this.histories.get(chatId)!.peopleRead : null }
  /** Every message the conversation shows, its open thread's too. */
  shownRows(chatId: string): MessageItem[] { return [...this.rows(chatId), ...this.histories.get(chatId)?.view.threadMessages ?? []] }
  getHistory(chatId: string): ChatHistoryWindow | undefined { return this.histories.get(chatId)?.window }
  view(chatId: string, viewport?: ConversationViewport): ConversationSnapshot {
    const window = this.history(chatId, viewport), entry = this.histories.get(chatId)!, shared = entry.view
    if (!viewport) return shared
    // A closed window's seed is drawn only as of the newest roster the account knows: one a whole read moved past, or a
    // seat its line never took, is not drawn until this opening's line writes.
    const at = this.seedRosters.get(chatId)
    const { memberReadSeqs, memberJoinSeqs } = (entry.written || at === undefined || at >= this.account(chatId).known ? this.readSeeds.get(chatId) : undefined) ?? NO_SEED
    if (viewport.shared !== shared || viewport.snapshot?.messageWindow !== window.getSnapshot() || viewport.snapshot.memberReadSeqs !== memberReadSeqs) {
      viewport.shared = shared
      viewport.snapshot = { ...shared, memberReadSeqs, memberJoinSeqs, messageWindow: window.getSnapshot() }
    }
    return viewport.snapshot!
  }
  patchView(chatId: string, patch: Partial<ConversationSnapshot>): void {
    const entry = this.histories.get(chatId)
    if (!entry || Object.entries(patch).every(([key, value]) => Object.is(entry.view[key as keyof ConversationSnapshot], value))) return
    entry.view = { ...entry.view, ...patch }
    // Reads are written only once this opening has answered who the members are (chatLineChannel holds them till then),
    // so what it has is the painted seed.
    if (patch.memberReadSeqs && this.accountId) { this.readSeeds.set(chatId, { memberReadSeqs: entry.view.memberReadSeqs, memberJoinSeqs: entry.view.memberJoinSeqs }); entry.written = true }
    this.publish(chatId)
  }
  history(chatId: string, viewport?: ConversationViewport): ChatHistoryWindow {
    if (viewport) {
      if (viewport.owner !== this || !viewport.window) {
        viewport.owner = this
        viewport.window = new ChatHistoryWindow(this.accountId)
        viewport.window.reset(chatId, this.get(chatId))
      }
      this.history(chatId)
      return viewport.window
    }
    const existing = this.histories.get(chatId)
    if (existing) return existing.window
    const window = new ChatHistoryWindow(this.accountId)
    window.reset(chatId, this.get(chatId))
    const stop = window.subscribe(() => {
      const entry = this.histories.get(chatId)!
      entry.view = { ...entry.view, messageWindow: window.getSnapshot() }
      super.set(chatId, window.getSnapshot().messages)
      this.publish(chatId)
    })
    this.histories.set(chatId, { window, stop, receipts: new Set(), peopleRead: new Set(), view: {
      messageWindow: window.getSnapshot(), openSettled: false, openCovered: false, loading: window.getSnapshot().messages.length === 0, memberReadSeqs: {}, memberJoinSeqs: {},
      activeThreadRootId: null, threadMessages: [], loadingThread: false,
    } })
    super.set(chatId, window.getSnapshot().messages)
    return window
  }
  private publish(chatId: string): void {
    for (const listener of this.listeners.get(chatId)?.keys() ?? []) listener(this.get(chatId) ?? [])
  }
  readonly setFollowingTail = (chatId: string, viewport: ConversationViewport, following: boolean | undefined): void => {
    viewport.following = following
    if (following !== undefined) this.history(chatId, viewport).setFollowingTail(following)
  }
  readonly subscribe = (chatId: string, listener: Listener, start?: () => () => void, viewport: ConversationViewport = {}): (() => void) => {
    let listeners = this.listeners.get(chatId)
    if (!listeners) this.listeners.set(chatId, listeners = new Map())
    const window = this.history(chatId, viewport)
    listeners.set(listener, viewport)
    const stopWindow = window.subscribe(() => listener(window.getSnapshot().messages))
    // One read owner per observed chat: the first viewport that reads starts it, a passive one only on an empty window.
    const entry = this.histories.get(chatId)!
    if (start && !entry.stopReading && (!viewport.passive || window.getSnapshot().messages.length === 0)) entry.stopReading = start()
    listener(window.getSnapshot().messages)
    return () => {
      stopWindow(); window.invalidate(); listeners.delete(listener)
      if (listeners.size === 0) {
        this.listeners.delete(chatId)
        const history = this.histories.get(chatId)
        // The seed keeps the version its reads are as of, to move with the room's roster events while closed: its line's if
        // this opening's line wrote it, otherwise the one it was kept with (@@@seed-seat: a version moves only with the seats).
        const roster = (history?.written ? this.rosterOf(chatId) : this.seedRosters.get(chatId)) ?? null
        history?.stopReading?.(); history?.window.invalidate(); history?.stop(); this.histories.delete(chatId)
        const rows = this.get(chatId)
        if (!rows?.length || !this.isGroup(chatId)) this.forgetSeed(chatId)
        else if (roster !== null) {
          this.seedRosters.set(chatId, roster)
          // Only a seed this opening's line wrote is of now; one it did not write keeps what it was kept with.
          const held = this.account(chatId).held?.seats
          if (history?.written && held?.length && held.every(seat => seat.last_read_seq !== undefined)) this.seedsWithReads.add(chatId)
          else if (history?.written) this.seedsWithReads.delete(chatId)
        }
        if (rows) super.set(chatId, trimToMessageWindow(rows))
      }
    }
  }
}
