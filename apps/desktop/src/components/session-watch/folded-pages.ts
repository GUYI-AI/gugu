import { mapWithConcurrency } from '@gugu/core/shared/mapWithConcurrency'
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

/** A synthetic process row also starts with its turn id. Turn ids can themselves contain colons. */
function owner(ids: ReadonlySet<string>, item: string) {
  for (let end = item.lastIndexOf(':'); end > 0; end = item.lastIndexOf(':', end - 1)) {
    const id = item.slice(0, end)
    if (ids.has(id)) return id
  }
}

type Scope = { run: number; epoch: string | null; closed: boolean }
type Demand = { turn: TranscriptTurn; next: string | undefined; scope: Scope }
const currentScope = (asked: Scope, now: Scope) =>
  !now.closed && asked.run === now.run && asked.epoch === now.epoch

/** Join only consecutive requested turns. Crossing a gap would fetch an unopened fold. */
function pagesOf(batch: Demand[]) {
  const groups: Demand[][] = []
  for (const demand of batch) {
    const last = groups.at(-1)
    if (last && last.length < 16 && last.at(-1)?.next === demand.turn.id) last.push(demand)
    else groups.push([demand])
  }
  return groups
}

/** A byte-limited response keeps the newest suffix. Ask for the missing prefix using its own anchor. */
async function readPage(pages: WholePages, group: Demand[], current: () => boolean, turns: Map<string, TranscriptTurn>) {
  let count = group.length
  let next = group[count - 1]!.next
  while (count && current()) {
    const { turn: last, scope } = group[count - 1]!
    const page = next ? await pages.older(next, count) : await pages.snapshot(count)
    if (('cursor' in page ? page.cursor.epoch : page.epoch) !== scope.epoch) break
    // The host may have appended turns since the last push. Only a snapshot can move
    // past our window. If it moved entirely, try its oldest anchor once.
    const end = page.turns.findLastIndex(t => t.id === last.id && t.startedAt === last.startedAt)
    if (end < 0) {
      if (next || !page.turns.length) throw new Error('Held turn missing from timeline page')
      next = page.turns[0]!.id
      continue
    }
    for (let i = end; i >= 0 && count; i--) {
      const expected = group[count - 1]!.turn
      const turn = page.turns[i]!
      if (turn.id !== expected.id || turn.startedAt !== expected.startedAt) break
      next = turn.id
      turns.set(turn.id, turn)
      count--
    }
  }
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
  const wanted = new Map<string, Scope>()
  const index = new WeakMap<readonly TranscriptTurn[], Set<string>>()
  let timer: ReturnType<typeof setTimeout> | null = null
  const collect = (scope: Scope): Demand[] => {
    const turns = input.turns()
    const batch: Demand[] = []
    for (const [i, turn] of turns.entries()) {
      const id = turn.id
      const asked = wanted.get(id)
      if (!asked || !currentScope(asked, scope) || !turnHeld(turn)) continue
      const next = turns[i + 1]?.id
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
    const groups = pagesOf(batch)
    const results = await mapWithConcurrency(groups, async group => {
      const turns = new Map<string, TranscriptTurn>()
      try {
        await readPage(input.pages, group, () => currentScope(scope, input.scope()), turns)
        return { turns }
      } catch (error) {
        // A later request for a clipped prefix can fail after the newer rows arrived.
        return { turns, error }
      }
    })
    const latest = new Map(input.turns().map(turn => [turn.id, turn]))
    const whole = new Map<string, TranscriptTurn>()
    const errors: unknown[] = []
    for (const [i, group] of groups.entries()) {
      const result = results[i]!
      let report = false
      for (const demand of group) {
        const { turn } = demand
        if (reading.get(turn.id) !== demand) continue
        reading.delete(turn.id)
        const current = latest.get(turn.id)
        if (!current || current.startedAt !== turn.startedAt || !currentScope(scope, input.scope())) continue
        const read = result.turns.get(turn.id)
        if (!read) {
          if ('error' in result && turn.items.some(item => itemHeld(item) && current.items.includes(item))) report = true
          continue
        }
        const filled = fillUnchanged(turn, current, read)
        if (filled) whole.set(turn.id, filled)
      }
      if (report) errors.push(result.error)
    }
    if (whole.size) input.land(whole)
    for (const error of errors) input.failed(error)
  }
  return (itemId) => {
    const scope = input.scope()
    if (scope.closed) return
    const turns = input.turns()
    let ids = index.get(turns)
    if (!ids) {
      ids = new Set(turns.map(turn => turn.id))
      index.set(turns, ids)
    }
    const id = owner(ids, itemId)
    if (id === undefined) return
    wanted.set(id, scope)
    timer ??= setTimeout(() => void read(), 30)
  }
}
