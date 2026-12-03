import Database from 'better-sqlite3'
import { join } from 'node:path'
import { redactSecretsInText } from '../../src/session/shared/core/session-import/grok-bot/redact'
import type { ExternalConversation, ExternalMessage } from '../../src/session/shared/core/session-import/external-conversation-import'
import { plainHomePath, thisMachine, type SetupMachine } from '../sessionpage/host-api/external-import'
import type { CursorSelection } from './cursor'

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i

/** Only live sessions from the app's own catalog. Deleted sessions can still have JSONL files. */
export function workBuddySessions(machine = thisMachine()): CursorSelection {
  const root = join(machine.home, '.workbuddy')
  const file = join(root, 'workbuddy.db')
  if (!plainHomePath(machine, file) || !machine.fs.lstat(file)?.isFile()) return { rows: [], failed: 0 }
  const db = new Database(file, { readonly: true, fileMustExist: true })
  try {
    db.pragma('trusted_schema = OFF')
    db.pragma('query_only = ON')
    const sessions = db.prepare(`SELECT id, user_id, COALESCE(NULLIF(custom_title, ''), title) AS title
      FROM sessions WHERE deleted_at IS NULL`).all() as { id: string; user_id: string; title: string | null }[]
    if (new Set(sessions.map(row => row.user_id)).size > 1) throw new Error('Multiple WorkBuddy accounts')
    const titles = new Map(sessions.map(row => [row.id, row.title]))
    const projects = join(root, 'projects')
    const rows: CursorSelection['rows'] = []
    if (!plainHomePath(machine, projects)) return { rows, failed: 0 }
    for (const name of machine.fs.readdir(projects) ?? []) {
      const folder = join(projects, name)
      if (!machine.fs.lstat(folder)?.isDirectory()) continue
      for (const filename of machine.fs.readdir(folder) ?? []) {
        if (!filename.endsWith('.jsonl')) continue
        const id = filename.slice(0, -6)
        if (!UUID.test(id) || !titles.has(id)) continue
        const path = join(folder, filename)
        const stat = machine.fs.lstat(path)
        if (stat?.isFile() && stat.nlink === 1) rows.push({ sourceId: id, title: titles.get(id) ?? null, path })
      }
    }
    return { rows, failed: 0 }
  } finally { db.close() }
}

export function workBuddyConversation(row: CursorSelection['rows'][number], machine: SetupMachine = thisMachine()): ExternalConversation | null {
  if (!row.path || !plainHomePath(machine, row.path)) return null
  const bytes = machine.fs.read(row.path, 32 * 1024 * 1024, false, true)
  if (!bytes) return null
  const messages: ExternalMessage[] = []
  for (const line of bytes.toString('utf8').split('\n')) {
    if (!line.trim()) continue
    const event = JSON.parse(line)
    if (event?.type !== 'message' || event.sessionId !== row.sourceId
      || (event.role !== 'user' && event.role !== 'assistant') || !Array.isArray(event.content)) continue
    const body = event.content.flatMap((part: { type?: string; text?: string } | null) =>
      (part?.type === 'input_text' || part?.type === 'output_text' || part?.type === 'text') && typeof part.text === 'string' ? [part.text] : []).join('\n')
    const visible = event.role === 'user' ? /<user_query>([\s\S]*?)<\/user_query>/.exec(body)?.[1] ?? body.replace(/<system-reminder>[\s\S]*?(?:<\/system-reminder>|$)/g, '') : body
    const text = redactSecretsInText(visible.trim())
    if (text) messages.push({ role: event.role, text, at: Number.isSafeInteger(event.timestamp) ? event.timestamp : null })
  }
  if (!messages.length) return null
  return { sourceId: row.sourceId, title: redactSecretsInText(row.title?.trim() || messages[0]!.text).slice(0, 200), messages }
}

