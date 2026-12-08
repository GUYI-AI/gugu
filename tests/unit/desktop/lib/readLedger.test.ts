import { describe, expect, it } from 'vitest'
import { noteRead, readLedger, readerSignal } from '../../../../apps/desktop/src/lib/readLedger'

// @@@read-ledger: every backend read records who asked for it; the reader rides on the request's AbortSignal.
describe('read ledger', () => {
  it('records the reader a signal carries, and "unlabeled" when none does', () => {
    noteRead('https://db.example/rest/v1/rpc/list_rows', 'POST', readerSignal('list'))
    noteRead('https://db.example/rest/v1/users?select=id&id=in.(a,b)', 'GET', new AbortController().signal)
    noteRead('https://db.example/auth/v1/token?grant_type=refresh_token', 'POST', undefined)
    expect(readLedger().slice(-3).map(({ reader, method, target }) => ({ reader, method, target }))).toEqual([
      { reader: 'list', method: 'POST', target: 'rpc:list_rows' },
      { reader: 'unlabeled', method: 'GET', target: 'table:users' },
      { reader: 'unlabeled', method: 'POST', target: 'auth:token' },
    ])
  })

  it('a reader signal still aborts with the signal it follows', () => {
    const parent = new AbortController()
    const tagged = readerSignal('message-window', parent.signal)
    parent.abort()
    expect(tagged.aborted).toBe(true)
  })

  it('labels a signal of its own, never the one it follows (other reads share that one)', () => {
    const parent = new AbortController()
    const tagged = readerSignal('presence', parent.signal)
    expect(tagged).not.toBe(parent.signal)
    noteRead('https://db.example/rest/v1/rpc/get_agent_presence_batch', 'POST', parent.signal)
    expect(readLedger().at(-1)?.reader).toBe('unlabeled')
  })
})
