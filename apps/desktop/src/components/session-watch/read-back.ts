import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { TimelineOlderResult } from '@gugu/session-core/session-record/contract'

/**
 * Reading a history back to a turn far above what is held, without waiting for one page before asking for the next.
 *
 * A host gives the page before a turn: `page(b)` is the newest turns older than `b`, as many as fit. Where a page ends
 * is the host's to say (a count of turns or a size in bytes), so a reader cannot name the second page before it holds
 * the first, and a far jump read that way costs a round trip per page however fast the line is.
 *
 * It can name any turn it knows to be in the history, though. Write `H[s..b)` for the turns from `s` up to, not
 * including, `b`. Reading pages back from `b` until one holds `s`, and cutting that one at `s`, gives exactly
 * `H[s..b)` (`readStretch`), and for cuts `b > c1 > … > ck`:
 *
 *   H[ck..b) = H[ck..c(k-1)) ++ … ++ H[c1..b)
 *
 * The stretches on the right depend on nothing but their own two ends, so they are read at the same time, and joined
 * in order they are what one reader going page by page would hold. That holds for any cuts: a cut the history does not
 * have makes its stretch run to the top, where the join ends. The price of a cut is the part of one page that lies
 * beyond it, read twice.
 *
 * This is the one way older turns are read. With nothing known of the way there are no cuts, and the read back is one
 * stretch: the pages one after another until the turn to reach is held. With nothing to reach it is the page before.
 */

type ReadPage = (before: string) => Promise<TimelineOlderResult>
type Reach = (turn: TranscriptTurn) => boolean

/**
 * Where a read back goes. `through`: turns known to lie above what is held, newest first (a rail's outline), all of
 * them newer than the turn to reach; none when nothing is known. `reach`: says the turn to reach when it sees it.
 */
export type ReadBackTo = { through: readonly string[]; reach: Reach }

/**
 * `H[until..before)`: pages read back from `before` until one holds a turn `until` says, cut there. The whole rest
 * when none does. `wanted`: asked after each page; null once the stretch is wanted no more.
 */
export async function readStretch(read: ReadPage, before: string, until: Reach, wanted: () => boolean = () => true): Promise<TimelineOlderResult | null> {
  let turns: TranscriptTurn[] = []
  let epoch: string | undefined
  for (let from = before; ;) {
    const page = await read(from)
    if (!wanted()) return null
    // Another history answered: what was gathered is not a stretch of it. The reader takes this page as it would alone.
    if (epoch !== undefined && page.epoch !== epoch) return page
    epoch = page.epoch
    const at = page.turns.findIndex(until)
    if (at >= 0) return { epoch, turns: [...page.turns.slice(at), ...turns], hasOlder: at > 0 || page.hasOlder }
    turns = [...page.turns, ...turns]
    const oldest = page.turns.at(0)
    if (!page.hasOlder || !oldest) return { epoch, turns, hasOlder: false }
    from = oldest.id
  }
}

/** The cuts of a read back through `known` (newest first): one every `every` of them, and the last. */
export function cutsThrough(known: readonly string[], every: number): string[] {
  const cuts: string[] = []
  for (let at = every - 1; at < known.length - 1; at += every) cuts.push(known[at]!)
  const last = known.at(-1)
  if (last !== undefined) cuts.push(last)
  return cuts
}

/**
 * Reads back from `before` to the turn `to.reach` says: one stretch per `every` turns of `to.through` and one from
 * the last of them on, at most `width` at a time. Hands them to `land` newest first, each as soon as it and all the
 * newer ones are in, at most `piece` turns a time (a stretch is several pages, and a reader draws what lands in one
 * go). `land` says whether the turns joined what is held; when they did not (the history moved on meanwhile), or a
 * stretch held the turn to reach or the top, nothing older is landed. Without `to`: the page before.
 */
export async function readBack(input: {
  read: ReadPage
  before: string
  to?: ReadBackTo
  every: number
  width: number
  piece: number
  land: (turns: TimelineOlderResult) => boolean | Promise<boolean>
}): Promise<void> {
  const { read, width, land } = input
  // Nothing to reach: any turn will do, and the stretch is the first page.
  const reach = input.to?.reach ?? (() => true)
  const cuts = cutsThrough(input.to?.through ?? [], input.every)
  const ends: Reach[] = [...cuts.map((id) => (turn: TranscriptTurn) => turn.id === id), reach]
  let stopped = false
  const quiet = (one: Promise<unknown>) => one.then(() => undefined, () => undefined)
  // Stretch `at` starts when stretch `at - width` is in: at most `width` are being read.
  const stretches: Promise<TimelineOlderResult | null>[] = []
  for (let at = 0; at < ends.length; at += 1) {
    const start = async () => (stopped ? null : readStretch(read, at === 0 ? input.before : cuts[at - 1]!, ends[at]!, () => !stopped))
    const stretch = at < width ? start() : quiet(stretches[at - width]!).then(start)
    // One that fails after the join ended is nobody's to hear.
    void quiet(stretch)
    stretches.push(stretch)
  }
  try {
    for (const reading of stretches) {
      const stretch = await reading
      if (!stretch) return
      for (let end = stretch.turns.length; ;) {
        const from = Math.max(0, end - input.piece)
        if (!(await land({ epoch: stretch.epoch, turns: stretch.turns.slice(from, end), hasOlder: from > 0 || stretch.hasOlder }))) return
        if (from === 0) break
        end = from
      }
      if (!stretch.hasOlder || stretch.turns.some(reach)) return
    }
  } finally {
    stopped = true
  }
}
