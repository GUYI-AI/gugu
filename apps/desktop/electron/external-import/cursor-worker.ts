import { scanCursorHistory, importCursorHistoryBatch } from './cursor'
import type { CursorRequest, CursorResponse } from './cursor-process'
import { ExternalHistoryStore } from './store'
import { sendWorkerReply } from '../foundation/worker-reply'

process.once('message', (request: CursorRequest) => {
  void (async (): Promise<CursorResponse> => {
    const signal = new AbortController().signal
    if (request.action === 'scan') return { action: 'scan', result: await scanCursorHistory(signal) }
    const store = new ExternalHistoryStore(request.directory)
    try {
      return { action: 'import', result: await importCursorHistoryBatch(request, store, signal) }
    } finally { store.close() }
  })().then(
    sendWorkerReply,
    () => sendWorkerReply({ error: 'Cursor history could not be read' }),
  )
})
