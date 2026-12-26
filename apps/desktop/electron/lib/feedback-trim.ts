import { openRecord as open } from '@gugu/core/local/files/openChecked'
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

const TAIL_CHUNK = 1024 * 1024

/**
 * The end of a line-per-entry file, back to the first chunk holding a line earlier than `from`: a long session's
 * record or log is not read whole into the main process. A file that is not there yet reads as empty.
 */
export async function readTail(path: string, timeOf: (line: string) => number | undefined, from: number): Promise<string> {
  const file = await open(path, 'r').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!file) return ''
  try {
    const chunks: Buffer[] = []
    for (let end = (await file.stat()).size; end > 0;) {
      const start = Math.max(0, end - TAIL_CHUNK)
      const { buffer } = await file.read(Buffer.alloc(end - start), 0, end - start, start)
      chunks.unshift(buffer)
      end = start
      if (buffer.toString('utf8').split('\n').some((line) => (timeOf(line) ?? Infinity) < from)) break
    }
    return Buffer.concat(chunks).toString('utf8')
  } finally {
    await file.close()
  }
}

/**
 * Gzips `content` within `max` bytes: while over, cuts the oldest half of the first non-empty list in `trimOrder`
 * (logs, then the record, then the journal). Always ends; with every list empty what is left is the context alone.
 */
export async function fitBundle(content: unknown, trimOrder: string[][], max: number): Promise<Uint8Array<ArrayBuffer>> {
  for (;;) {
    const packed = new Uint8Array(await gzipAsync(JSON.stringify(content)))
    const lines = trimOrder.find((list) => list.length > 0)
    if (packed.byteLength <= max || !lines) return packed
    lines.splice(0, Math.ceil(lines.length / 2))
  }
}
