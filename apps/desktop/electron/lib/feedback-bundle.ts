import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { WebContents } from 'electron'
import type { FeedbackAttachments, FeedbackContext, FeedbackItem } from '../../shared/feedback-attachments'
import { currentLogFile, redactText } from './logger'
import { currentTaskLogFile } from '../session/main/lib/file-logger'
import { journalTurns } from '../session/main/core/sessions/session-journal'
import { locateRow, readSessionRow } from '../session/main/core/session-timeline/session-rows'

/** One cap for everything a report carries; logs give way first, being the longest and the least specific. */
export const FEEDBACK_ATTACHMENTS_MAX_BYTES = 3 * 1024 * 1024
const LOG_LEAD_MS = 10 * 60_000
const RECORD_MARGIN_MS = 2 * 60_000
const JOURNAL_TURNS = 3

/**
 * @@@feedback-collect - runs before the form draws, so the screenshot shows what the person saw. Nothing leaves the
 * machine here: the renderer uploads the result only when the person submits. Logs go through the same redaction as
 * when they were written; the session's own records are attached as they are (design v3).
 */
export async function collectFeedbackAttachments(window: WebContents | null, context: FeedbackContext): Promise<FeedbackAttachments> {
  const now = Date.now()
  const image = window && !window.isDestroyed() ? await window.capturePage() : null
  const screenshot = image && !image.isEmpty() ? new Uint8Array(image.toJPEG(80)) : null
  const from = context.turn?.startedAt ?? now
  const journal = context.sessionId ? await readJournal(context.sessionId, context.turn?.id) : []
  const record = context.sessionId ? await readRecordLines(context.sessionId, from - RECORD_MARGIN_MS, (context.turn?.endedAt ?? now) + RECORD_MARGIN_MS) : null
  const logs: Record<string, string[]> = {}
  for (const file of [currentLogFile(), currentTaskLogFile()]) {
    if (file) logs[basename(file)] = linesSince(await readIfThere(file), from - LOG_LEAD_MS).map(redactText)
  }
  const budget = FEEDBACK_ATTACHMENTS_MAX_BYTES - (screenshot?.byteLength ?? 0)
  const sizeOf = () => bytes(journal) + bytes(record?.lines ?? []) + bytes(logs)
  // Over the cap: drop the oldest log lines, then the oldest record lines, then the oldest turns.
  const logLists = Object.values(logs)
  while (sizeOf() > budget) {
    const longest = logLists.reduce((a, b) => (b.length > a.length ? b : a), [] as string[])
    if (longest.length > 0) longest.splice(0, Math.ceil(longest.length / 10))
    else if (record && record.lines.length > 0) record.lines.splice(0, Math.ceil(record.lines.length / 10))
    else if (journal.length > 0) journal.shift()
    else break
  }
  const items: FeedbackItem[] = [
    ...(screenshot ? [{ kind: 'screenshot' as const, bytes: screenshot.byteLength }] : []),
    ...(journal.length > 0 ? [{ kind: 'journal' as const, bytes: bytes(journal) }] : []),
    ...(record && record.lines.length > 0 ? [{ kind: 'record' as const, bytes: bytes(record.lines) }] : []),
    ...(logLists.some((lines) => lines.length > 0) ? [{ kind: 'logs' as const, bytes: bytes(logs) }] : []),
  ]
  const hasBundle = items.some((item) => item.kind !== 'screenshot')
  const bundle = hasBundle ? new Uint8Array(gzipSync(JSON.stringify({ context, collectedAt: now, journal, record, logs }))) : null
  return { screenshot, bundle, items }
}

async function readJournal(sessionId: string, turnId: string | undefined) {
  const turns = await journalTurns(sessionId)
  const end = turnId ? turns.findIndex((turn) => turn.id === turnId) + 1 : 0
  return turns.slice(0, end > 0 ? end : turns.length).slice(-JOURNAL_TURNS)
}

/** The agent's own record lines in the turn's time window. Records kept in a database (no line timestamps) are left out. */
async function readRecordLines(sessionId: string, from: number, to: number) {
  const row = readSessionRow(sessionId)
  const location = row ? locateRow(row) : null
  if (!location?.supported) return null
  const { createSessionRecordSource } = await import('@gugu/session-core/session-record')
  const path = await createSessionRecordSource(location.locator, { readMode: 'snapshot' }).recordPath?.().catch(() => null)
  if (!path?.endsWith('.jsonl')) return null
  const lines = linesWithin(await readFile(path, 'utf8'), (line) => {
    const at = /"timestamp":"([^"]+)"/.exec(line)?.[1]
    return at ? Date.parse(at) : undefined
  }, from, to)
  return { harness: location.locator.harness, file: basename(path), lines }
}

/** gugu-main writes pino's epoch ms, gugu-task an ISO string. */
const linesSince = (text: string, from: number) => linesWithin(text, (line) => {
  const [, ms, iso] = /"time":(?:(\d{13})|"([^"]+)")/.exec(line) ?? []
  return ms ? Number(ms) : iso ? Date.parse(iso) : undefined
}, from, Infinity)

/** Lines whose own time is in the window; a line without one goes with the line before it (a stack, a wrapped payload). */
function linesWithin(text: string, timeOf: (line: string) => number | undefined, from: number, to: number): string[] {
  let keep = false
  return text.split('\n').filter((line) => {
    if (!line) return false
    const at = timeOf(line)
    if (at !== undefined) keep = at >= from && at <= to
    return keep
  })
}

/** A log not written yet this run is empty, not a failure. */
async function readIfThere(file: string): Promise<string> {
  try { return await readFile(file, 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
}

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8')
