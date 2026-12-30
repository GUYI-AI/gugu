/**
 * A call prepares its session through the page's mirror of session life. A host that restarts while the call waits
 * counts its versions from 1 again, and its link comes back (a new epoch of the mirror).
 *
 * Before: the wait took a failed view only when `view.version > before.version`. The restarted host's failure stayed
 * below that number, so the call waited out its 30 s and said `session-timeout` instead of the host's failure.
 *
 * Can it judge false: put the version comparison back and the call never takes that failure (its wait runs out).
 */
import { describe, expect, it } from 'vitest'
import type { LifeView } from '@shared/core/sessions/session-life'
import { readLifeVia, watchLife, type LifeRoute } from '../stores/session-life-views'
import { prepareCallSession } from './prepare-call-session'

function view(version: number, kind: LifeView['kind'], message?: string): LifeView {
  return {
    sessionId: 's-call', version, kind, stage: null, pending: { count: 0, items: [] },
    hold: kind === 'failed' ? 'start-failed' : null,
    failure: kind === 'failed' ? { at: 'channel', step: null, message: message!, cause: { name: 'Error', message: message! } } : null,
    lastExit: null, nativeSession: null,
  } as unknown as LifeView
}

describe('a call prepared across a host restart', () => {
  it('reports the restarted host failure though its version is below the one it started after', async () => {
    let current = view(9, 'dormant')
    let link: (open: boolean) => void = () => {}
    const route: LifeRoute = {
      key: 'device-call',
      read: async () => current,
      listen: () => () => {},
      onLink: (change) => { link = change; return () => {} },
    }
    const release = watchLife(route, 's-call')
    let clock = 0
    const start = async () => {
      // The host restarts, fails the start, and the link comes back.
      link(false)
      current = view(2, 'failed', 'Resource not found')
      link(true)
    }
    const wait = async () => { clock += 1; if (clock > 50) throw new Error('waited out') }
    try {
      await expect(prepareCallSession(() => readLifeVia(route, 's-call'), start, new AbortController().signal, wait))
        .resolves.toEqual({ kind: 'session-failed', detail: 'Resource not found' })
    } finally {
      release()
    }
  })
})
