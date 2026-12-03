import { readGrokChats, scanGrokChats } from '../sessionpage/host-api/external-import'
import { workBuddyConversation, workBuddySessions } from './workbuddy'
import { scanCursorHistory, importCursorHistoryBatch } from './cursor'
import type { CursorRequest, CursorResponse } from './cursor-process'
import { ExternalHistoryStore } from './store'

process.once('disconnect', () => process.exit(0))
process.once('message', (request: CursorRequest) => {
  void (async (): Promise<CursorResponse> => {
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
      const pending = rows.filter(row => !store.has(request.owner, request.source, row.sourceId))
      const grok = request.source === 'grok-bot' && pending.length ? readGrokChats(undefined, new Set(pending.map(row => row.sourceId))) ?? [] : []
      const imported = []
      let alreadyImported = rows.length - pending.length
      let failed = 0
      for (const row of pending) {
        try {
          const current = workBuddy.find(one => one.sourceId === row.sourceId && one.path === row.path)
          const conversation = current ? workBuddyConversation(current) : grok.find(one => one.sourceId === row.sourceId)
          if (!conversation) { failed++; continue }
          const result = store.import(request.owner, request.source, conversation)
          if (result) imported.push(result)
          else alreadyImported++
        } catch { failed++ }
      }
      return { action: 'import', result: { total, done, imported, alreadyImported, failed } }
    } finally { store.close() }
  })().then(
    result => process.send?.(result, () => process.disconnect()),
    () => process.send?.({ error: `${request.source} history could not be read` }, () => process.disconnect()),
  )
})
