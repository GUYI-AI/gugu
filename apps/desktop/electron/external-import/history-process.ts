import { fork } from '@gugu/core/local/childProcess'
import type { ExternalImportBatch, LocalHistorySource } from '../../src/session/shared/core/session-import/external-conversation-import'
import type { HistorySelection } from './history-selection'

export type HistoryRequest = { source: LocalHistorySource } & ({ action: 'scan' } | {
  action: 'import'
  owner: string
  directory: string
  selection: HistorySelection
  offset: number
  size: number
})
export type HistoryResponse = { action: 'scan'; result: HistorySelection } | { action: 'import'; result: ExternalImportBatch }
type Reply = HistoryResponse | { error: string }

/** One operation per child: native SQLite and conversation bodies never enter the UI process. */
export function runHistoryProcess(entry: string, request: HistoryRequest, signal: AbortSignal): Promise<HistoryResponse> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = fork(entry, [], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      execArgv: [],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      serialization: 'advanced',
    })
    let reply: Reply | undefined
    let failure: unknown
    // Drain stderr without copying source paths or message contents into the parent.
    child.stderr?.resume()
    child.stderr?.on('error', error => { failure = error })
    const abort = () => { failure = signal.reason ?? new Error('History import cancelled'); child.kill('SIGKILL') }
    signal.addEventListener('abort', abort, { once: true })
    child.on('error', error => { failure = error })
    child.on('message', message => { reply = message as Reply })
    child.once('close', (code, exitSignal) => {
      signal.removeEventListener('abort', abort)
      if (failure) reject(failure)
      else if (code !== 0 || !reply) reject(new Error(`History import process exited (${exitSignal ?? code})`))
      else if ('error' in reply) reject(new Error(reply.error))
      else if (reply.action !== request.action) reject(new Error('Invalid history import response'))
      else resolve(reply)
    })
    try { child.send(request, error => { if (error) { failure = error; child.kill('SIGKILL') } }) }
    catch (error) { failure = error; child.kill('SIGKILL') }
    if (signal.aborted) abort()
  })
}
