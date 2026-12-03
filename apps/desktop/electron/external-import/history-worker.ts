import { readGrokChats, scanGrokChats } from '../sessionpage/host-api/external-import'
import { workBuddyConversation, workBuddySessions } from './workbuddy'
import { scanCursorHistory, importCursorHistoryBatch } from './cursor'
import type { HistoryRequest, HistoryResponse } from './history-process'
import { importErrorMessage, parseImportError } from '../../src/session/shared/core/session-import/import-error-code'
import type { ExternalImportBatch } from '../../src/session/shared/core/session-import/external-conversation-import'
import { ExternalHistoryStore } from './store'

function safeReason(error: unknown) {
  const parsed = error instanceof Error && parseImportError(error.message)
  return parsed ? importErrorMessage(parsed.code, parsed.name) : importErrorMessage('transcript-unreadable')
}

process.once('disconnect', () => process.exit(0))
process.once('message', (request: HistoryRequest) => {
  void (async (): Promise<HistoryResponse> => {
    const signal = new AbortController().signal
    if (request.action === 'scan') {
      const result = request.source === 'cursor' ? await scanCursorHistory(signal)
        : request.source === 'workbuddy' ? workBuddySessions()
        : { rows: scanGrokChats(), failed: 0 }
      return { action: 'scan', result }
    }
    const store = new ExternalHistoryStore(request.directory)
    try {
      if (request.source === 'cursor') return { action: 'import', result: await importCursorHistoryBatch(request, store, signal) }
      const workBuddy = request.source === 'workbuddy' ? workBuddySessions().rows : []
      const total = request.selection.rows.length
      const done = Math.min(total, request.offset + request.size)
      const rows = request.selection.rows.slice(request.offset, done)
      const pending = rows.filter(row => row.error || !store.has(request.owner, request.source, row.sourceId, row.version))
      const issues: NonNullable<ExternalImportBatch['issues']> = []
      const errors = new Map<string, unknown>()
      const grokIds = pending.filter(row => !row.error).map(row => row.sourceId)
      const grok = request.source === 'grok-bot' && grokIds.length
        ? readGrokChats(undefined, new Set(grokIds), (id, error) => errors.set(id, error)) ?? [] : []
      const imported = []
      let alreadyImported = rows.length - pending.length
      let failed = 0
      for (const row of pending) {
        try {
          if (row.error) throw new Error(row.error)
          if (errors.has(row.sourceId)) throw errors.get(row.sourceId)
          const current = workBuddy.find(one => one.sourceId === row.sourceId && one.path === row.path)
          const conversation = current ? workBuddyConversation(current) : grok.find(one => one.sourceId === row.sourceId)
          if (!conversation) throw new Error(importErrorMessage('transcript-unreadable'))
          const result = store.import(request.owner, request.source, conversation, row.version)
          if (result) imported.push(result)
          else alreadyImported++
          if (conversation.warning) issues.push({ sourceId: row.sourceId, title: conversation.title, reason: conversation.warning, partial: true })
        } catch (error) {
          issues.push({ sourceId: row.sourceId, title: row.title ?? request.source, reason: safeReason(error), partial: false })
          failed++
        }
      }
      return { action: 'import', result: { total, done, imported, alreadyImported, failed, issues } }
    } finally { store.close() }
  })().then(
    result => process.send?.(result, () => process.disconnect()),
    error => process.send?.({ error: safeReason(error) }, () => process.disconnect()),
  )
})
