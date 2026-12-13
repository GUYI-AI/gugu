/**
 * @@@local-writes - what I do to a conversation here: pin, mute, read. It is written to its cell, like a push or a read,
 * and shows at once; the server's word replaces it when it is as new (@@@mine), so no older answer undoes it.
 */
import { readsWholeChat } from '@gugu/core/shared/ui/chatModels'
import { createClock } from '../connection/clock'
import { rendererLogger } from '../log'
import type { CellTable } from './cells'
import { lineOf, readTo, type Setting } from './conversation'

const log = rendererLogger('sync/local-writes')

export function createLocalWrites(at: {
  table: CellTable
  /** My seat's pin or mute; answers the settings version it committed. */
  commit: (id: string, set: Setting) => Promise<number>
  /** My read position, through the one that keeps it until the server has it. */
  sendRead: (id: string, seq: number, answered?: boolean) => Promise<unknown>
}) {
  const { table } = at

  // A read position read here but not yet handed to the one that keeps it (its queue could not be written: the phone's
  // storage was gone). Seeing the same message again does not read it again, so it is handed over again on its own.
  const unsent = new Map<string, number>()
  const retry = createClock(() => true)
  function send(id: string): void {
    const seq = unsent.get(id)
    if (seq === undefined) return
    at.sendRead(id, seq).then(() => {
      if (unsent.get(id) === seq) { unsent.delete(id); retry.done(id) }
    }, (error: unknown) => {
      log.error({ chatId: id, error: String(error) }, 'my read position was not sent')
      retry.failed(id, () => send(id))
    })
  }

  /** What I read is a fact: it stays read here, whether or not the server could be told yet. */
  function read(id: string, seq: number): void {
    const c = table.get(id)
    if (!c || seq <= readTo(c)) return
    table.write([{ kind: 'read-here', id, seq }])
    unsent.set(id, Math.max(unsent.get(id) ?? 0, seq))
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
      table.write([{ kind: 'read-here', id, seq }])
      await at.sendRead(id, seq, true)
    },
    /**
     * I saw this message. A direct conversation is read to its end, any other as far as I saw; `toEnd`: I am looking at
     * its end (@@@in-view), so what its row already knows of and the window is about to draw is read too.
     */
    saw(id: string, seq: number, toEnd = readsWhole(id)): void {
      const c = table.get(id)
      if (c) read(id, toEnd ? Math.max(seq, lineOf(c).latest_seq) : seq)
    },
    stop: retry.clear,
  }
}
