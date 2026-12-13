import type { MessageItem } from '@gugu/core/shared/types/chat'
import { advanceMemberReadSeq } from '@gugu/core/shared/ui/messageState'
import { mergeMessagesById } from '@gugu/core/shared/ui/messageListModels'
import { ChatHistoryWindow, type HistoryWindow } from './chatHistoryWindow'
import { trimToMessageWindow } from './chatMessageWindow'

export type ConversationSnapshot = {
  messageWindow: HistoryWindow
  openSettled: boolean
  loading: boolean
  memberReadSeqs: Record<string, number>
  activeThreadRootId: string | null
  threadMessages: MessageItem[]
  loadingThread: boolean
}
/** `passive`: a viewport that only looks (a preview) starts the conversation's reads only when nothing is local yet. */
export type ConversationViewport = { chatId?: string | null; passive?: boolean; owner?: ChatWindowCache; following?: boolean; window?: ChatHistoryWindow; snapshot?: ConversationSnapshot; shared?: ConversationSnapshot }
type Listener = (rows: MessageItem[]) => void
const NO_READS = Object.freeze({})

/** Account data and receipts are shared; each presenter owns its history range and navigation. */
export class ChatWindowCache extends Map<string, MessageItem[]> {
  constructor(private readonly accountId: string | null = null, private readonly isGroup: (id: string) => boolean = () => false) { super() }
  // Display only. Never feed a prior opening's reads into the new opening's monotone merge.
  private readonly readSeeds = new Map<string, Record<string, number>>()
  /** The roster version a seed answered at, and the newest one the conversation has said since (@@@read-seed). */
  private readonly seedRosters = new Map<string, { answered: number; seen: number }>()
  clearReadSeeds(): void { this.readSeeds.clear(); this.seedRosters.clear() }
  forgetReadSeed(chatId: string): void {
    this.seedRosters.delete(chatId)
    if (this.readSeeds.delete(chatId)) this.publish(chatId)
  }
  /** A seed whose roster moved since it answered: drawn as it stands, never advanced, never lent to a next opening. */
  private seedOutdated(chatId: string): boolean {
    const roster = this.seedRosters.get(chatId)
    return !!roster && roster.seen > roster.answered
  }
  /** The conversation said its roster is at `v` (@@@room-changes); before any answer too, so a late older one stays outdated. */
  rosterMoved(chatId: string, v: number): void {
    const roster = this.seedRosters.get(chatId)
    if (roster) roster.seen = Math.max(roster.seen, v)
    else this.seedRosters.set(chatId, { answered: -1, seen: v })
  }
  private readonly histories = new Map<string, { window: ChatHistoryWindow; stop: () => void; stopReading?: () => void; receipts: Set<string>; peopleRead: Set<string>; view: ConversationSnapshot }>()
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
  establishTail(chatId: string, rows: MessageItem[]): void {
    this.history(chatId).establishTail(rows)
    for (const viewport of this.listeners.get(chatId)?.values() ?? []) viewport.window?.establishTail(rows)
  }
  override delete(chatId: string): boolean {
    this.getHistory(chatId)?.reset(chatId)
    for (const viewport of this.listeners.get(chatId)?.values() ?? []) viewport.window?.reset(chatId)
    this.patchView(chatId, { activeThreadRootId: null, threadMessages: [], loadingThread: false, memberReadSeqs: {} })
    this.readSeeds.delete(chatId); this.seedRosters.delete(chatId)
    const deleted = super.delete(chatId)
    if (deleted) this.publish(chatId)
    return deleted
  }
  override clear(): void {
    for (const id of [...this.keys()]) this.delete(id)
    super.clear()
  }
  /** A line reads it now: its channel opens it again when what it holds goes stale (its roster changing). */
  isRead(chatId: string): boolean { return !!this.histories.get(chatId)?.stopReading }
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
    const window = this.history(chatId, viewport), shared = this.histories.get(chatId)!.view
    if (!viewport) return shared
    const memberReadSeqs = this.readSeeds.get(chatId) ?? NO_READS
    if (viewport.shared !== shared || viewport.snapshot?.messageWindow !== window.getSnapshot() || viewport.snapshot.memberReadSeqs !== memberReadSeqs) {
      viewport.shared = shared
      viewport.snapshot = { ...shared, memberReadSeqs, messageWindow: window.getSnapshot() }
    }
    return viewport.snapshot!
  }
  patchView(chatId: string, patch: Partial<ConversationSnapshot>, reader: string | null = null, roster?: number): void {
    const entry = this.histories.get(chatId)
    if (!entry || Object.entries(patch).every(([key, value]) => Object.is(entry.view[key as keyof ConversationSnapshot], value))) return
    if (patch.memberReadSeqs && this.accountId) {
      // @@@read-seed - what is painted: the last complete answer (an open, reader null) at the newest roster heard, whose
      // members alone are the denominator. A read advances a member of it; a read of anyone else (a member who joined
      // since) is not painted until the next open answers, and the painted reads stay meanwhile. Once the roster moves
      // past the answer, the seed only stands, and an answer from before the move does not replace it: old members'
      // reads on an old member set would complete a denominator that lacks the newcomer (a false full ring). A borrowed
      // seed never shares its object with the new window, whose live reads start empty.
      const seed = this.readSeeds.get(chatId)
      if (reader === null) {
        const seen = Math.max(this.seedRosters.get(chatId)?.seen ?? -1, roster ?? -1)
        if (roster === undefined || roster >= seen) {
          this.readSeeds.set(chatId, patch.memberReadSeqs)
          if (roster !== undefined) this.seedRosters.set(chatId, { answered: roster, seen })
        }
      } else if (seed && !this.seedOutdated(chatId) && Object.hasOwn(seed, reader) && Object.hasOwn(patch.memberReadSeqs, reader)) {
        this.readSeeds.set(chatId, advanceMemberReadSeq(seed, reader, patch.memberReadSeqs[reader]!))
      }
    }
    entry.view = { ...entry.view, ...patch }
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
      messageWindow: window.getSnapshot(), openSettled: false, loading: window.getSnapshot().messages.length === 0, memberReadSeqs: {},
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
        history?.stopReading?.(); history?.window.invalidate(); history?.stop(); this.histories.delete(chatId)
        const rows = this.get(chatId)
        if (!rows?.length || !this.isGroup(chatId) || this.seedOutdated(chatId)) { this.readSeeds.delete(chatId); this.seedRosters.delete(chatId) }
        if (rows) super.set(chatId, trimToMessageWindow(rows))
      }
    }
  }
}
