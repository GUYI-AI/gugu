import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { LeanPage, TimelineOlderResult, TimelineSnapshot } from '@gugu/session-core/session-record/contract'
import { itemHeld, turnHeld } from '@gugu/session-core/session-record/held-turn'

/**
 * @@@folded-pages-reader — the one place a reader of another machine's timeline asks for pages in their folded form
 * (transport-trim `@@@folded-form`: what the conversation view keeps behind a fold is left out and the item marked
 * `held`) and reads a held turn back whole when a row of it comes on screen from behind a fold (`onHeldShown`).
 * Pages are a snapshot, an older page, and the snapshot a reset answer to a subscribe / after carries (the stream
 * passes its line's `lean` on all of them); the batches pushed as the conversation moves go whole.
 * Every reader of a remote session reads through the session's stream (`session-stream`), so every one reads the folded
 * form its line names (`TimelinePages`): a folded page keeps what reply progress and question cards read. A host that
 * does not know `lean` sends whole pages, which hold nothing back, so nothing is read again.
 */
export const FOLDED: LeanPage = 'folded'

/**
 * How a line's pages come, the same for every reader of a session over it: how many turns the first page and an older
 * page hold (absent: what the host gives), and their form (`lean`; absent: whole). It belongs to the line, ❌ to the
 * view that happens to open the session first: one session's stream is one copy, read one way.
 */
export type TimelinePages = { readonly first?: number; readonly older?: number; readonly lean?: LeanPage }

/** How a reader asks its machine for a page, whole (never folded): the newest turns, or the turns before one. */
export type WholePages = {
  snapshot(limit: number): Promise<Pick<TimelineSnapshot, 'turns' | 'cursor'>>
  older(beforeTurnId: string, limit: number): Promise<Pick<TimelineOlderResult, 'turns' | 'epoch'>>
}

/** Rows of a turn carry the turn's id before their own (`<turn>:<item>`). */
const heldTurnOf = (turns: readonly TranscriptTurn[], itemId: string) =>
  turns.find((turn) => itemId.startsWith(`${turn.id}:`) && turnHeld(turn))

type Scope = { run: number; epoch: string | null; closed: boolean }
type Demand = { turn: TranscriptTurn; next: string | undefined; scope: Scope }
const currentScope = (asked: Scope, now: Scope) =>
  !now.closed && asked.run === now.run && asked.epoch === now.epoch

/** A whole read may already be on a different timeline before the reset reaches our subscription. */
async function wholeTurn(pages: WholePages, { turn, next, scope }: Demand): Promise<TranscriptTurn | null> {
  const page = next ? await pages.older(next, 1) : await pages.snapshot(1)
  const epoch = 'cursor' in page ? page.cursor.epoch : page.epoch
  const result = page.turns.at(-1)
  return epoch === scope.epoch && result?.id === turn.id && result.startedAt === turn.startedAt ? result : null
}

/**
 * @@@folded-read-race - the page has no cursor to commit. A newer push can arrive while any of the
 * grouped reads is in flight. mergeTurnPatch keeps unchanged items by reference, so only those exact
 * stubs still belong to this read. Keep the current turn's order, metadata and additions.
 */
function fillUnchanged(requested: TranscriptTurn, current: TranscriptTurn, read: TranscriptTurn): TranscriptTurn | null {
  const stubs = new Set(requested.items.filter(itemHeld))
  const full = new Map(read.items.map(item => [item.id, item]))
  const items = current.items.map(item => stubs.has(item) ? full.get(item.id) ?? item : item)
  return items.some((item, i) => item !== current.items[i]) ? { ...current, items } : null
}

/** The turns with each held one replaced by its whole read; one revised meanwhile (no longer held) stays as it is. */
export function withWholeTurns(turns: readonly TranscriptTurn[], whole: ReadonlyMap<string, TranscriptTurn>): TranscriptTurn[] {
  return turns.map((turn) => (turnHeld(turn) ? whole.get(turn.id) ?? turn : turn))
}

/**
 * Reads held turns back as their rows come on screen. Opening a fold brings many rows at once: their turns are read
 * together and land as one change. A failed read is reported (`failed`) and may be asked for again.
 */
export function createHeldTurnReader(input: {
  pages: WholePages
  scope: () => Scope
  turns: () => readonly TranscriptTurn[]
  land: (whole: ReadonlyMap<string, TranscriptTurn>) => void
  failed: (error: unknown) => void
}): (itemId: string) => void {
  // A replacement page can reuse a turn id while its predecessor is still being read.
  const reading = new Map<string, Demand>()
  const wanted = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | null = null
  const collect = (scope: Scope): Demand[] => {
    const turns = input.turns()
    const batch: Demand[] = []
    for (const id of wanted) {
      const index = turns.findIndex(turn => turn.id === id)
      const turn = turns[index]
      if (scope.closed || !turn || !turnHeld(turn)) continue
      const next = turns[index + 1]?.id
      const prior = reading.get(id)
      if (prior && currentScope(prior.scope, scope) && prior.next === next && prior.turn.startedAt === turn.startedAt &&
          turn.items.every(item => !itemHeld(item) || prior.turn.items.includes(item))) continue
      const demand = { turn, next, scope }
      reading.set(id, demand)
      batch.push(demand)
    }
    wanted.clear()
    return batch
  }
  const read = async () => {
    timer = null
    const scope = input.scope()
    const batch = collect(scope)
    if (!batch.length) return
    const results = await Promise.allSettled(batch.map(demand => wholeTurn(input.pages, demand)))
    const latest = new Map(input.turns().map(turn => [turn.id, turn]))
    const whole = new Map<string, TranscriptTurn>()
    const errors: unknown[] = []
    for (const [index, demand] of batch.entries()) {
      const { turn } = demand
      if (reading.get(turn.id) !== demand) continue
      reading.delete(turn.id)
      const current = latest.get(turn.id)
      if (!current || current.startedAt !== turn.startedAt || !currentScope(scope, input.scope())) continue
      const result = results[index]!
      if (result.status === 'rejected') {
        if (turn.items.some(item => itemHeld(item) && current.items.includes(item))) errors.push(result.reason)
        continue
      }
      const filled = result.value && fillUnchanged(turn, current, result.value)
      if (filled) whole.set(turn.id, filled)
    }
    if (whole.size) input.land(whole)
    for (const error of errors) input.failed(error)
  }
  return (itemId) => {
    const turn = heldTurnOf(input.turns(), itemId)
    if (!turn || input.scope().closed) return
    wanted.add(turn.id)
    timer ??= setTimeout(() => void read(), 30)
  }
}
