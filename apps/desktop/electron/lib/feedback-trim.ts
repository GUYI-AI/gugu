import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import type { FeedbackContext } from '../../shared/feedback-attachments'

const gzipAsync = promisify(gzip)

export const LOG_LEAD_MS = 10 * 60_000
export const MARGIN_MS = 2 * 60_000

type Span = { from: number; to: number }
/** 'turn': the turn's own start and end. 'opened': the entry had no turn times (avatar menu, a replayed turn), so the window ends when the form opened. */
export type FeedbackWindow = { basis: 'turn' | 'opened'; record: Span; logs: Span }

export function feedbackWindow(context: FeedbackContext, now: number): FeedbackWindow {
  const startedAt = context.turn?.startedAt
  const start = startedAt ?? now
  const end = startedAt === undefined ? now : (context.turn?.endedAt ?? now)
  return {
    basis: startedAt === undefined ? 'opened' : 'turn',
    record: { from: start - MARGIN_MS, to: end + MARGIN_MS },
    logs: { from: start - LOG_LEAD_MS, to: end + MARGIN_MS },
  }
}

/** Lines whose own time is in the span; a line without one goes with the line before it (a stack, a wrapped payload). */
export function linesWithin(text: string, timeOf: (line: string) => number | undefined, span: Span): string[] {
  let keep = false
  return text.split('\n').filter((line) => {
    if (!line) return false
    const at = timeOf(line)
    if (at !== undefined) keep = at >= span.from && at <= span.to
    return keep
  })
}

/**
 * Gzips `content` within `max` compressed bytes. Over it, drops the oldest lines of `trimOrder`, group by group (logs
 * first, being the longest and the least specific); within a group, from each list in proportion to its size. Line
 * sizes are counted once; each round costs one async gzip, sized from the last round's compression ratio.
 */
export async function fitBundle(content: unknown, trimOrder: string[][][], max: number): Promise<Uint8Array<ArrayBuffer>> {
  const sizes = trimOrder.map((group) => group.map((lines) => lines.map((line) => Buffer.byteLength(line) + 3)))
  let raw = Buffer.byteLength(JSON.stringify(content))
  for (let round = 0; ; round++) {
    const packed = await gzipAsync(JSON.stringify(content))
    if (packed.byteLength <= max) return new Uint8Array(packed)
    if (round === 4) throw new Error(`Feedback bundle still ${packed.byteLength} bytes gzipped after trimming (cap ${max})`)
    let excess = raw - Math.floor((max / packed.byteLength) * raw * 0.9)
    trimOrder.forEach((group, g) => {
      const groupBytes = sizes[g].reduce((sum, list) => sum + list.reduce((a, b) => a + b, 0), 0)
      if (excess <= 0 || groupBytes === 0) return
      const share = Math.min(1, excess / groupBytes)
      group.forEach((lines, l) => {
        let drop = 0
        let dropped = 0
        const target = share * sizes[g][l].reduce((a, b) => a + b, 0)
        while (drop < lines.length && dropped < target) dropped += sizes[g][l][drop++]
        lines.splice(0, drop)
        sizes[g][l].splice(0, drop)
        excess -= dropped
        raw -= dropped
      })
    })
  }
}
