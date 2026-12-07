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
 */

type ReadPage = (before: string) => Promise<TimelineOlderResult>

/**
 * `H[until..before)`: pages read back from `before` until one holds `until`, cut there. The whole rest when none does.
 * `wanted`: asked after each page; null once the stretch is wanted no more.
 */
export async function readStretch(read: ReadPage, before: string, until: string, wanted: () => boolean = () => true): Promise<TimelineOlderResult | null> {
  let turns: TranscriptTurn[] = []
  let epoch: string | undefined
  for (let from = before; ;) {
    const page = await read(from)
    if (!wanted()) return null
    // Another history answered: what was gathered is not a stretch of it. The reader takes this page as it would alone.
    if (epoch !== undefined && page.epoch !== epoch) return page
    epoch = page.epoch
    const at = page.turns.findIndex((turn) => turn.id === until)
    if (at >= 0) return { epoch, turns: [...page.turns.slice(at), ...turns], hasOlder: at > 0 || page.hasOlder }
    turns = [...page.turns, ...turns]
    const oldest = page.turns.at(0)
    if (!page.hasOlder || !oldest) return { epoch, turns, hasOlder: false }
    from = oldest.id
  }
}

/**
 * The cuts of a read back through `known`: turns of the history older than what is held, newest first, the last one
 * the turn to reach. One cut every `every` of them, and the last. `every` is a few pages' worth: a cut costs part of a
 * page, so a stretch should be several.
 */
export function cutsThrough(known: readonly string[], every: number): string[] {
  const cuts: string[] = []
  for (let at = every - 1; at < known.length - 1; at += every) cuts.push(known[at]!)
  const last = known.at(-1)
  if (last !== undefined) cuts.push(last)
  return cuts
}

/**
 * Reads `H[cuts.at(-1)..before)` as its stretches, at most `width` at a time, and hands them to `land` newest first,
 * each as soon as it and all the newer ones are in. `land` says whether the stretch joined what is held; when it did
 * not (the history moved on meanwhile), or a stretch reached the top, nothing older is landed.
 */
export async function readBack(input: {
  read: ReadPage
  before: string
  cuts: readonly string[]
  width: number
  land: (stretch: TimelineOlderResult) => boolean
}): Promise<void> {
  const { read, cuts, width, land } = input
  let stopped = false
  const quiet = (one: Promise<unknown>) => one.then(() => undefined, () => undefined)
  // Stretch `at` starts when stretch `at - width` is in: at most `width` are being read.
  const stretches: Promise<TimelineOlderResult | null>[] = []
  for (let at = 0; at < cuts.length; at += 1) {
    const turn = at < width ? Promise.resolve() : quiet(stretches[at - width]!)
    const stretch = turn.then(() => (stopped ? null : readStretch(read, at === 0 ? input.before : cuts[at - 1]!, cuts[at]!, () => !stopped)))
    // One that fails after the join ended is nobody's to hear.
    void quiet(stretch)
    stretches.push(stretch)
  }
  try {
    for (const reading of stretches) {
      const stretch = await reading
      if (!stretch || !land(stretch) || !stretch.hasOlder) return
    }
  } finally {
    stopped = true
  }
}
