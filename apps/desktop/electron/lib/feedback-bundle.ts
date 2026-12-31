import { basename } from 'node:path'
import type { WebContents } from 'electron'
import { withoutHelpLink } from '@gugu/session-core/acp'
import { redactAll, redactReport } from '@gugu/session-shared/logger'
import type { FeedbackAttachments, FeedbackContext, FeedbackItem, SessionFeedback, SessionFeedbackReading } from '../../shared/feedback-attachments'
import { currentLogFile } from './logger'
import { feedbackWindow, fitBundle, linesWithin, readTail, type FeedbackWindow } from './feedback-trim'
import { currentSessionLogFile } from '../sessionpage/host-api/feedback-bundle'
import { journalTurns } from '../sessionpage/host-api/feedback-bundle'
import { sessionRecordFile } from '../sessionpage/host-api/feedback-bundle'

/** The diagnostics bundle, gzipped; logs give way first. The window screenshot has its own cap. */
const BUNDLE_MAX_BYTES = 3 * 1024 * 1024
const WINDOW_SHOT_MAX_BYTES = 1024 * 1024
const JOURNAL_TURNS = 3

/**
 * @@@feedback-collect - runs before the form draws, so the screenshot shows what the person saw. Nothing leaves the
 * machine here: the renderer uploads the result only when the person submits. Every line in the bundle (journal,
 * agent record, logs) and the turn's error line go through redactAll, the redaction the task log is written with (a
 * crash report's through redactReport: keys and tokens only); the
 * bundle also says which window it was cut from and how the reported turn was matched in the journal. Nothing here
 * fails the report: a screenshot over its cap is left out, a file not there yet reads as empty, the trim always ends.
 */
export async function collectFeedbackAttachments(window: WebContents, context: FeedbackContext, session: SessionFeedbackReading): Promise<FeedbackAttachments> {
  const now = Date.now()
  const screenshot = await captureWindow(window)
  const span = feedbackWindow(context, now)
  const { journal, record } = 'unavailable' in session ? { journal: null, record: null } : session
  const redact = redaction(context)
  const logs = await readLogs(span, redact)
  // The account's own process writes files of the same names in its own directory.
  if (!('unavailable' in session) && session.pid !== process.pid) {
    for (const [name, lines] of Object.entries(session.logs)) logs[`account-process/${name}`] = lines
  }
  // Lines are redacted where they are read; every other piece of text in the bundle is redacted here.
  const content = {
    context: redactStrings(context, redact), collectedAt: now, window: span,
    journal: journal && { ...journal, turnId: redactStrings(journal.turnId, redact) },
    record: record && { ...record, file: redact(record.file) },
    logs,
    ...('unavailable' in session ? { sessionUnavailable: redact(session.unavailable) } : {}),
  }
  const hasBundle = Boolean(journal?.turns.length || record?.lines.length || Object.values(logs).some((lines) => lines.length > 0))
  // Trims the lists in place, so the sizes below are what is sent.
  const bundle = hasBundle ? await fitBundle(content, [...Object.values(logs), record?.lines ?? [], journal?.turns ?? []], BUNDLE_MAX_BYTES) : null
  const items: FeedbackItem[] = [
    ...(journal && journal.turns.length > 0 ? [{ kind: 'journal' as const, bytes: bytes(journal.turns) }] : []),
    ...(record && record.lines.length > 0 ? [{ kind: 'record' as const, bytes: bytes(record.lines) }] : []),
    ...(Object.values(logs).some((lines) => lines.length > 0) ? [{ kind: 'logs' as const, bytes: bytes(logs) }] : []),
  ]
  return { screenshot, bundle, items }
}

/** The part of a report the process that holds the sessions has: the window itself, or the account's own process. */
export async function collectSessionFeedback(context: FeedbackContext): Promise<SessionFeedback> {
  const span = feedbackWindow(context, Date.now())
  const journal = context.sessionId ? await readJournal(context.sessionId, context.turn, redaction(context)) : null
  return {
    pid: process.pid,
    journal,
    // The current record can describe a different run. Do not attach its history for an unmatched turn.
    record: context.sessionId && (!context.turn || journal?.matchedBy) ? await readRecordLines(context.sessionId, span, redaction(context)) : null,
    logs: await readLogs(span, redaction(context)),
  }
}

const redaction = (context: FeedbackContext) => context.keysOnly ? redactReport : redactAll

function redactStrings<T>(value: T, redact: (text: string) => string): T {
  if (typeof value === 'string') return redact(value) as T
  if (typeof value !== 'object' || value === null) return value
  if (Array.isArray(value)) return value.map((entry) => redactStrings(entry, redact)) as T
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, redactStrings(entry, redact)])) as T
}

/** This process's log files in the log window. */
async function readLogs(span: FeedbackWindow, redact: (line: string) => string): Promise<Record<string, string[]>> {
  const logs: Record<string, string[]> = {}
  for (const file of [currentLogFile(), currentSessionLogFile()]) {
    if (file) logs[basename(file)] = linesWithin(await readTail(file, logTime, span.logs.from), logTime, span.logs).map(redact)
  }
  return logs
}

/** JPEG data URL of the window; at half size when the full one is over the cap, left out when that is over too. */
async function captureWindow(window: WebContents): Promise<string | null> {
  if (window.isDestroyed()) return null
  const image = await window.capturePage()
  if (image.isEmpty()) return null
  for (const scaled of [image, image.resize({ width: Math.round(image.getSize().width / 2) })]) {
    const jpeg = scaled.toJPEG(80)
    if (jpeg.byteLength <= WINDOW_SHOT_MAX_BYTES) return `data:image/jpeg;base64,${jpeg.toString('base64')}`
  }
  return null
}

/** Runtime ids repeat after restart. A reconstructed turn can instead have a different id from the journal. */
async function readJournal(sessionId: string, turn: FeedbackContext['turn'], redact: (line: string) => string) {
  const turns = await journalTurns(sessionId)
  let matchedBy: 'id' | 'time' | null = null
  let through = turns.length
  if (turn) {
    const { id, startedAt } = turn
    const sameId = turns.some(entry => entry.id === id)
    const matches = turns.filter(entry => sameId
      ? entry.id === id && (startedAt === undefined || entry.startedAt === startedAt)
      : startedAt !== undefined && entry.startedAt !== undefined &&
        entry.startedAt <= startedAt && startedAt <= (entry.endedAt ?? entry.startedAt))
    // No match or more than one: neither the latest turn nor an arbitrary occurrence is evidence of this error.
    if (matches.length !== 1) return { turnId: id, matchedBy: null, turns: [] }
    matchedBy = sameId ? 'id' : 'time'
    through = turns.indexOf(matches[0]!) + 1
  }
  const selected = turns.slice(Math.max(0, through - JOURNAL_TURNS), through)
  return { turnId: turn?.id ?? null, matchedBy, turns: selected.map(entry => redact(JSON.stringify(withoutHelpLink(entry)))) }
}

/** The agent's own record lines in the record window. Records kept in a database (no line timestamps) are left out. */
async function readRecordLines(sessionId: string, span: FeedbackWindow, redact: (line: string) => string) {
  const record = await sessionRecordFile(sessionId)
  if (!record) return null
  const lines = linesWithin(await readTail(record.path, recordTime, span.record.from), recordTime, span.record).map(redact)
  return { harness: record.harness, file: basename(record.path), lines }
}

function recordTime(line: string): number | undefined {
  const at = /"timestamp":"([^"]+)"/.exec(line)?.[1]
  return at ? Date.parse(at) : undefined
}

/** gugu-main writes pino's epoch ms, gugu-task an ISO string. */
function logTime(line: string): number | undefined {
  const [, ms, iso] = /"time":(?:(\d{13})|"([^"]+)")/.exec(line) ?? []
  return ms ? Number(ms) : iso ? Date.parse(iso) : undefined
}

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8')
