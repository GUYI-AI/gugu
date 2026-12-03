import { importError, importErrorMessage } from '../../src/session/shared/core/session-import/import-error-code'
import Database from 'better-sqlite3'
import { join } from 'node:path'
import { redactSecretsInText } from '../../src/session/shared/core/session-import/redact'
import type { ExternalConversation, ExternalMessage } from '../../src/session/shared/core/session-import/external-conversation-import'
import { historySizeError, historyVersion, MAX_HISTORY_BYTES, multipleSourceAccounts, plainHomePath, thisMachine, type SetupMachine } from '../sessionpage/host-api/external-import'
import type { HistorySelection } from './history-selection'

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i

/** Only live sessions from the app's own catalog. Deleted sessions can still have JSONL files. */
export function workBuddySessions(machine = thisMachine()): HistorySelection {
  const root = join(machine.home, '.workbuddy')
  const file = join(root, 'workbuddy.db')
  if (!plainHomePath(machine, file) || !machine.fs.lstat(file)?.isFile()) return { rows: [], failed: 0 }
  const db = new Database(file, { readonly: true, fileMustExist: true })
  try {
    db.pragma('trusted_schema = OFF')
    db.pragma('query_only = ON')
    const sessions = db.prepare(`SELECT id, user_id, COALESCE(NULLIF(custom_title, ''), title) AS title
      FROM sessions WHERE deleted_at IS NULL`).all() as { id: string; user_id: string | null; title: string | null }[]
    if (multipleSourceAccounts(sessions.map(row => row.user_id))) throw importError('history-multiple-accounts')
    const byId = new Map(sessions.map(row => [row.id, row]))
    const projects = join(root, 'projects')
    const rows: HistorySelection['rows'] = []
    if (!plainHomePath(machine, projects)) return { rows, failed: 0 }
    for (const name of machine.fs.readdir(projects) ?? []) {
      const folder = join(projects, name)
      if (!machine.fs.lstat(folder)?.isDirectory()) continue
      for (const filename of machine.fs.readdir(folder) ?? []) {
        if (!filename.endsWith('.jsonl')) continue
        const id = filename.slice(0, -6)
        const session = byId.get(id)
        if (!UUID.test(id) || !session) continue
        const path = join(folder, filename)
        const stat = machine.fs.lstat(path)
        if (stat?.isFile() && stat.nlink === 1) rows.push({ sourceId: id, title: session.title ? redactSecretsInText(session.title).slice(0, 200) : null, path,
          version: historyVersion(stat), error: session.user_id?.trim() ? historySizeError(stat.size) : importErrorMessage('history-unidentified-account') })
      }
    }
    return { rows, failed: 0 }
  } finally { db.close() }
}

type WorkBuddyEvent = { type?: unknown; sessionId?: unknown; role?: unknown; content?: unknown; timestamp?: unknown }

function visibleMessage(event: WorkBuddyEvent | null, sourceId: string): ExternalMessage | null {
  if (event?.type !== 'message' || event.sessionId !== sourceId
    || (event.role !== 'user' && event.role !== 'assistant') || !Array.isArray(event.content)) return null
  const body = event.content.flatMap((part: { type?: string; text?: string } | null) =>
    (part?.type === 'input_text' || part?.type === 'output_text' || part?.type === 'text') && typeof part.text === 'string' ? [part.text] : []).join('\n')
  const visible = event.role === 'user' ? /<user_query>([\s\S]*?)<\/user_query>/.exec(body)?.[1] ?? body.replace(/<system-reminder>[\s\S]*?(?:<\/system-reminder>|$)/g, '') : body
  const text = redactSecretsInText(visible.trim())
  return text ? { role: event.role, text, at: typeof event.timestamp === 'number' && Number.isSafeInteger(event.timestamp) ? event.timestamp : null } : null
}

export function workBuddyConversation(row: HistorySelection['rows'][number], machine: SetupMachine = thisMachine()): ExternalConversation | null {
  if (!row.path || !plainHomePath(machine, row.path)) return null
  if (row.error) throw new Error(row.error)
  const bytes = machine.fs.read(row.path, MAX_HISTORY_BYTES, false, true)
  if (!bytes) return null
  const messages: ExternalMessage[] = []
  let warning: string | undefined
  const lines = bytes.toString('utf8').split('\n')
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue
    let event: WorkBuddyEvent | null
    try { event = JSON.parse(line) }
    catch {
      if (index !== lines.length - 1) throw importError('transcript-unreadable', 'WorkBuddy')
      warning = importErrorMessage('history-partial-line')
      break
    }
    const message = visibleMessage(event, row.sourceId)
    if (message) messages.push(message)
  }
  if (!messages.length && warning) throw new Error(warning)
  if (!messages.length) return null
  return { sourceId: row.sourceId, title: redactSecretsInText(row.title?.trim() || messages[0]!.text).slice(0, 200), messages, ...(warning && { warning }) }
}
