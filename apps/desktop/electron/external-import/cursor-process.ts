import { runWorkerRequest } from '../foundation/worker-request'
import type { ExternalImportBatch } from '../../src/session/shared/core/session-import/external-conversation-import'
import type { CursorSelection } from './cursor'

export type CursorRequest = { action: 'scan' } | {
  action: 'import'
  owner: string
  directory: string
  selection: CursorSelection
  offset: number
  size: number
}
export type CursorResponse = { action: 'scan'; result: CursorSelection } | { action: 'import'; result: ExternalImportBatch }
type Reply = CursorResponse | { error: string }

/** One operation per child: native SQLite and conversation bodies never enter the UI process. */
export function runCursorProcess(entry: string, request: CursorRequest, signal: AbortSignal): Promise<CursorResponse> {
  return runWorkerRequest(entry, request, {
    signal,
    closed: (code, exitSignal) => new Error(`Cursor import process exited (${exitSignal ?? code})`),
    decode(value) {
      const reply = value as Reply
      if (!reply || typeof reply !== 'object') throw new Error('Invalid Cursor import response')
      if ('error' in reply) throw new Error(reply.error)
      if (reply.action !== request.action || !Number.isSafeInteger(reply.result?.failed)) throw new Error('Invalid Cursor import response')
      if (reply.action === 'scan' ? !Array.isArray(reply.result.rows)
        : !Array.isArray(reply.result.imported) || ![reply.result.alreadyImported, reply.result.done, reply.result.total].every(Number.isSafeInteger)) {
        throw new Error('Invalid Cursor import response')
      }
      return reply
    },
  })
}
