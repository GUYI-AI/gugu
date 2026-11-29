import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import type { WebContents } from 'electron'
import { redactAll } from '@gugu/session-shared/logger'
import type { FeedbackAttachments, FeedbackContext, FeedbackItem } from '../../shared/feedback-attachments'
import { currentLogFile } from './logger'
import { feedbackWindow, fitBundle, linesWithin, type FeedbackWindow } from './feedback-trim'
import { currentTaskLogFile } from '../session/main/lib/file-logger'
import { journalTurns } from '../session/main/core/sessions/session-journal'
import { locateRow, readSessionRow } from '../session/main/core/session-timeline/session-rows'

/** The diagnostics bundle, gzipped; logs give way first. The window screenshot has its own cap. */
export const FEEDBACK_BUNDLE_MAX_BYTES = 3 * 1024 * 1024
export const FEEDBACK_SCREENSHOT_MAX_BYTES = 1024 * 1024
const JOURNAL_TURNS = 3

/**
 * @@@feedback-collect - runs before the form draws, so the screenshot shows what the person saw. Nothing leaves the
 * machine here: the renderer uploads the result only when the person submits. Every line in the bundle (journal,
 * agent record, logs) goes through redactAll, the redaction the task log is written with; the bundle also says which
 * window it was cut from and how the reported turn was matched in the journal.
 */
export async function collectFeedbackAttachments(window: WebContents, context: FeedbackContext): Promise<FeedbackAttachments> {
  const now = Date.now()
  const screenshot = await captureWindow(window)
  const span = feedbackWindow(context, now)
  const journal = context.sessionId ? await readJournal(context.sessionId, context.turn) : null
  const record = context.sessionId ? await readRecordLines(context.sessionId, span) : null
  const logs: Record<string, string[]> = {}
  for (const file of [currentLogFile(), currentTaskLogFile()]) {
    if (file) logs[basename(file)] = linesWithin(await readIfThere(file), logTime, span.logs).map(redactAll)
  }
  const content = { context, collectedAt: now, window: span, journal, record, logs }
  const hasBundle = Boolean(journal?.turns.length || record?.lines.length || Object.values(logs).some((lines) => lines.length > 0))
  // Trims the lists in place, so the sizes below are what is sent.
  const bundle = hasBundle ? await fitBundle(content, [Object.values(logs), [record?.lines ?? []], [journal?.turns ?? []]], FEEDBACK_BUNDLE_MAX_BYTES) : null
  const items: FeedbackItem[] = [
    ...(screenshot ? [{ kind: 'screenshot' as const, bytes: screenshot.byteLength }] : []),
    ...(journal && journal.turns.length > 0 ? [{ kind: 'journal' as const, bytes: bytes(journal.turns) }] : []),
    ...(record && record.lines.length > 0 ? [{ kind: 'record' as const, bytes: bytes(record.lines) }] : []),
    ...(Object.values(logs).some((lines) => lines.length > 0) ? [{ kind: 'logs' as const, bytes: bytes(logs) }] : []),
  ]
  return { screenshot, bundle, items }
}

/** JPEG of the window; at half size when the full one is over the cap. */
async function captureWindow(window: WebContents): Promise<Uint8Array<ArrayBuffer> | null> {
  if (window.isDestroyed()) return null
  const image = await window.capturePage()
  if (image.isEmpty()) return null
  for (const scaled of [image, image.resize({ width: Math.round(image.getSize().width / 2) })]) {
    const jpeg = scaled.toJPEG(80)
    if (jpeg.byteLength <= FEEDBACK_SCREENSHOT_MAX_BYTES) return new Uint8Array(jpeg)
  }
  throw new Error(`Window screenshot over ${FEEDBACK_SCREENSHOT_MAX_BYTES} bytes even at half size`)
}

/**
 * The last turns up to the reported one. An agent with its own record shows turns rebuilt from that record, whose ids
 * the journal does not use, so the turn is matched by id, else by the journal turn whose span holds the reported start.
 * Neither: the latest turns, and `matchedBy: null` says so.
 */
async function readJournal(sessionId: string, turn: FeedbackContext['turn']) {
  const turns = await journalTurns(sessionId)
  let matchedBy: 'id' | 'time' | null = 'id'
  let index = turn ? turns.findIndex((entry) => entry.id === turn.id) : -1
  if (index < 0 && turn?.startedAt !== undefined) {
    const at = turn.startedAt
    matchedBy = 'time'
    index = turns.findLastIndex((entry) => entry.startedAt !== undefined && entry.startedAt <= at && at <= (entry.endedAt ?? Infinity))
  }
  if (index < 0) matchedBy = null
  const through = index >= 0 ? turns.slice(0, index + 1) : turns
  return { turnId: turn?.id ?? null, matchedBy, turns: through.slice(-JOURNAL_TURNS).map((entry) => redactAll(JSON.stringify(entry))) }
}

/** The agent's own record lines in the record window. Records kept in a database (no line timestamps) are left out. */
async function readRecordLines(sessionId: string, span: FeedbackWindow) {
  const row = readSessionRow(sessionId)
  const location = row ? locateRow(row) : null
  if (!location?.supported) return null
  const { createSessionRecordSource } = await import('@gugu/session-core/session-record')
  const path = await createSessionRecordSource(location.locator, { readMode: 'snapshot' }).recordPath?.().catch(() => null)
  if (!path?.endsWith('.jsonl')) return null
  const lines = linesWithin(await readFile(path, 'utf8'), (line) => {
    const at = /"timestamp":"([^"]+)"/.exec(line)?.[1]
    return at ? Date.parse(at) : undefined
  }, span.record).map(redactAll)
  return { harness: location.locator.harness, file: basename(path), lines }
}

/** gugu-main writes pino's epoch ms, gugu-task an ISO string. */
function logTime(line: string): number | undefined {
  const [, ms, iso] = /"time":(?:(\d{13})|"([^"]+)")/.exec(line) ?? []
  return ms ? Number(ms) : iso ? Date.parse(iso) : undefined
}

/** A log not written yet this run is empty, not a failure. */
async function readIfThere(file: string): Promise<string> {
  try { return await readFile(file, 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
}

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8')
