/**
 * @@@local-writes - what I do to a conversation here: pin, mute, read. It is written to its cell, like a push or a read,
 * and shows at once; the server's word replaces it when it is as new (@@@mine), so no older answer undoes it.
 */
import { readsWholeChat } from '@gugu/core/shared/ui/chatModels'
import { createClock } from '../connection/clock'
import { rendererLogger } from '../log'
import type { CellTable } from './cells'
import { lineOf, readTo, type Setting } from '@gugu/core/shared/chat-list/conversation'

const log = rendererLogger('sync/local-writes')

export function createLocalWrites(at: {
  table: CellTable
  /** My seat's pin or mute; answers the settings version it committed. */
  commit: (id: string, set: Setting) => Promise<number>
  /**
   * My read position, through the one that keeps it until the server has it. `queued`: called once it has it — a failure
   * after that is the server's answer, and the one that keeps it goes on by itself.
   */
  sendRead: (id: string, seq: number, answered?: boolean, queued?: () => void) => Promise<unknown>
}) {
  const { table } = at

  // A read position read here but not yet handed to the one that keeps it (its queue could not be written: the phone's
  // storage was gone). It is handed over again on its own, and again when the same message is seen. Every hand-over
  // belongs to this account's writer: once it stopped, nothing it began is handed over or tried again (the one that
  // keeps reads is the current account's, @@@local-writes-owner).
  const unsent = new Map<string, number>()
  /** The seq each conversation's hand-over in flight carries. */
  const out = new Map<string, number>()
  const retry = createClock(() => true)
  let stopped = false
  const handOver = (id: string, seq: number, answered?: boolean): Promise<unknown> => {
    out.set(id, seq)
    let taken = false
    const queued = () => {
      if (taken) return
      taken = true
      if (out.get(id) === seq) out.delete(id)
      if (stopped) return
      if (unsent.get(id) === seq) { unsent.delete(id); retry.done(id) } else send(id)
    }
    return at.sendRead(id, seq, answered, queued).then(queued, (error: unknown) => {
      log.error({ chatId: id, error: String(error) }, 'my read position was not sent')
      // Taken, then refused by the server: not handed over again (the one that keeps it decides what comes next).
      if (!taken) {
        if (out.get(id) === seq) out.delete(id)
        if (!stopped) retry.failed(id, () => send(id))
      }
      throw error
    })
  }
  function send(id: string): void {
    const seq = unsent.get(id)
    if (stopped || seq === undefined || out.get(id) === seq) return
    void handOver(id, seq).catch(() => undefined)
  }
  const unsentTo = (id: string, seq: number) => unsent.set(id, Math.max(unsent.get(id) ?? 0, seq))

  /** What I read is a fact: it stays read here, whether or not the server could be told yet. */
  function read(id: string, seq: number): void {
    const c = table.get(id)
    if (!c) return
    if (seq > readTo(c)) {
      table.write([{ kind: 'read-here', id, seq }])
      unsentTo(id, seq)
    }
    send(id)
  }
  const readsWhole = (id: string): boolean => {
    const kind = table.get(id)?.chat?.value.kind
    return !!kind && readsWholeChat(kind)
  }

  return {
    async set(id: string, set: Setting): Promise<void> {
      table.write([{ kind: 'set', id, set }])
      let settings_version: number | null = null
      try { settings_version = await at.commit(id, set) } finally { table.write([{ kind: 'set-ended', id, set, settings_version }]) }
    },
    readsWhole,
    /** Marked as read by hand, without being looked at; fails if the server did not say it took it (it is still read here, and told later). */
    async markRead(id: string, seq: number): Promise<void> {
      if (stopped) throw new Error('The account that marked it read is gone')
      table.write([{ kind: 'read-here', id, seq }])
      unsentTo(id, seq)
      await handOver(id, unsent.get(id)!, true)
    },
    /**
     * I saw this message. A direct conversation is read to its end, any other as far as I saw; `toEnd`: I am looking at
     * its end (@@@in-view), so what its row already knows of and the window is about to draw is read too.
     */
    saw(id: string, seq: number, toEnd = readsWhole(id)): void {
      const c = table.get(id)
      if (c) read(id, toEnd ? Math.max(seq, lineOf(c).latest_seq) : seq)
    },
    stop(): void { stopped = true; unsent.clear(); retry.clear() },
  }
}
