// @vitest-environment jsdom
/**
 * A restart from the session page waits for the host's answer: the first life view newer than the one it started after.
 * A host that restarts meanwhile counts its versions from 1 again, and its link comes back (a new epoch of the mirror).
 *
 * Before: the page polled `lifeView` and took a view only when `next.version > afterVersion`. The restarted host's
 * views stayed below that number, so the page stayed busy and never showed the host's answer.
 *
 * Can it judge false: put the version comparison back and the page never takes the restarted host's answer (busy stays
 * true).
 */
import React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { LifeView } from '@/session/shared/core/sessions/session-life'

const host = vi.hoisted(() => ({
  view: null as unknown,
  restarts: 0,
  restart: async () => {},
  readError: null as string | null,
  push: (_view: unknown) => {},
  link: (_open: boolean) => {},
}))

vi.mock('./sessionpage-rpc', () => ({
  machineRpc: () => ({
    sessions: {
      getUnarchivedSession: async () => [{ providerSessionState: 'missing', firstUtterance: 'hello' }],
      lifeView: async () => {
        if (host.readError) throw new Error(host.readError)
        return host.view
      },
      restartSession: async () => { host.restarts += 1; await host.restart() },
    },
  }),
  onMachineEvent: (_deviceId: string, _event: unknown, cb: (view: unknown) => void) => {
    host.push = (view) => { host.view = view; cb(view) }
    return () => {}
  },
  onLinkChange: (_deviceId: string, cb: (open: boolean) => void) => {
    host.link = cb
    return () => {}
  },
}))

const { useSessionRestart } = await import('./useSessionRestart')

function view(version: number, kind: LifeView['kind'], message?: string): LifeView {
  return {
    sessionId: 's-restart', version, kind, stage: null, resumes: true,
    pending: { count: 0, items: [] }, hold: kind === 'failed' ? 'start-failed' : null,
    failure: kind === 'failed' ? { at: 'channel', step: null, message: message!, cause: { name: 'Error', message: message! } } : null,
    lastExit: null, processExited: false, nativeSession: null,
  } as unknown as LifeView
}

let latest: ReturnType<typeof useSessionRestart> | null = null
const ready = vi.fn()
function Probe() {
  latest = useSessionRestart({
    deviceId: 'device-restart', projectId: 'project-restart', sessionId: 's-restart',
    missing: true, online: true, local: false, onReady: ready,
  })
  return null
}
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0)) })

describe('a restart from the session page across a host restart', () => {
  it('shows the restarted host answer though its version is below the one it started after', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host.view = view(9, 'dormant')
    const container = document.createElement('div')
    const root = createRoot(container)
    await act(async () => { root.render(<Probe />) })
    await flush()
    await act(async () => { await latest!.startFresh() })
    expect(host.restarts).toBe(1)
    expect(latest!.busy).toBe(true)
    // The host restarted (its versions count from 1 again) and failed the start; the link comes back.
    await act(async () => {
      host.link(false)
      host.view = view(2, 'failed', 'Resource not found')
      host.link(true)
    })
    await flush()
    // The page took the host's answer: no longer busy. The failure itself is the conversation's row (useHostStartFailure).
    expect(latest!.busy).toBe(false)
    expect(latest!.canStartFresh).toBe(false)
    act(() => root.unmount())
  })

  it('settles when the host rests before it acknowledges the restart, with no push after', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    ready.mockClear()
    host.view = view(9, 'dormant')
    let acknowledge = () => {}
    host.restart = () => new Promise<void>(resolve => { acknowledge = resolve })
    const root = createRoot(document.createElement('div'))
    await act(async () => { root.render(<Probe />) })
    await flush()
    let started = Promise.resolve()
    await act(async () => { started = latest!.startFresh() })
    await act(async () => { host.push(view(10, 'dormant')) })
    await flush()
    expect(ready).not.toHaveBeenCalled()
    await act(async () => { acknowledge(); await started })
    await flush()
    expect(ready).toHaveBeenCalledOnce()
    expect(latest!.busy).toBe(false)
    act(() => root.unmount())
  })

  it('ends the attempt when the one read after the link came back fails, and can try again', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host.view = view(9, 'dormant')
    host.restart = async () => {}
    host.restarts = 0
    const root = createRoot(document.createElement('div'))
    await act(async () => { root.render(<Probe />) })
    await flush()
    await act(async () => { await latest!.startFresh() })
    expect(latest!.busy).toBe(true)
    // The host finished the start while the link was down; the read on the new link fails and nothing is pushed.
    await act(async () => {
      host.link(false)
      host.view = view(2, 'ready')
      host.readError = 'host unreachable'
      host.link(true)
    })
    await flush()
    expect(latest!.busy).toBe(false)
    expect(latest!.error).toContain('host unreachable')
    expect(latest!.canStartFresh).toBe(true)
    // The next attempt is not ended by that earlier failure.
    host.readError = null
    host.view = view(2, 'dormant')
    let acknowledge = () => {}
    host.restart = () => new Promise<void>(resolve => { acknowledge = resolve })
    let again = Promise.resolve()
    await act(async () => { again = latest!.startFresh() })
    await flush()
    expect(host.restarts).toBe(2)
    expect(latest!.busy).toBe(true)
    expect(latest!.error).toBe(null)
    await act(async () => { host.push(view(3, 'ready')); acknowledge(); await again })
    await flush()
    expect(latest!.busy).toBe(false)
    act(() => root.unmount())
  })

  it('drops the queued prompt it showed as starting when the read after the link came back fails', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host.view = view(9, 'dormant')
    host.readError = null
    host.restart = async () => {}
    const root = createRoot(document.createElement('div'))
    await act(async () => { root.render(<Probe />) })
    await flush()
    await act(async () => { await latest!.startFresh() })
    await act(async () => {
      host.push({ ...view(10, 'starting'), stage: null,
        pending: { count: 1, items: [{ seq: 1, messageId: 'm-head', text: 'hello', state: 'queued' }] as never } })
    })
    await flush()
    expect(latest!.pendingPrompt?.id).toBe('m-head')
    await act(async () => {
      host.link(false)
      host.readError = 'host unreachable'
      host.link(true)
    })
    await flush()
    expect(latest!.pendingPrompt).toBe(null)
    expect(latest!.busy).toBe(false)
    expect(latest!.canStartFresh).toBe(true)
    host.readError = null
    act(() => root.unmount())
  })
})
