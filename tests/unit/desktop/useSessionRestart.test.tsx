// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useHostStartFailure } from '@/components/session-watch/useHostStartFailure'
import { useSessionLifeView } from '@/components/session-watch/useSessionLifeView'
import { useSessionRestart } from '@/components/session-watch/useSessionRestart'

const host = vi.hoisted(() => ({ lifeView: vi.fn(), getUnarchivedSession: vi.fn(), restartSession: vi.fn() }))
// No push from the host: what the page shows comes from what it reads.
vi.mock('@/components/session-watch/sessionpage-rpc', () => ({
  machineRpc: () => ({ sessions: host }), onMachineEvent: () => () => {}, onLinkChange: () => () => {},
}))
vi.mock('@/session/renderer/localization/locale-store', () => ({ translateSessionMessage: (key: string) => key }))

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  container = document.createElement('div')
  root = createRoot(container)
})
afterEach(async () => { await act(() => root.unmount()); vi.useRealTimers(); vi.clearAllMocks(); vi.unstubAllGlobals() })

let recovery: ReturnType<typeof useSessionRestart>
let row: ReturnType<typeof useHostStartFailure>
// The page's parts as SessionTimelinePage and SessionConversation wire them, with a record the host could not find.
function Probe() {
  recovery = useSessionRestart({ deviceId: 'd', projectId: 'p', sessionId: 's', missing: true, online: true, local: false, onReady: () => {} })
  const life = useSessionLifeView({ deviceId: 'd', local: false }, 's', true)
  row = useHostStartFailure(life.view, { deviceId: 'd', sessionId: 's', local: false, phoneHost: false, machine: null, onError: () => {} })
  return null
}

const view = (kind: string, version: number, more: object = {}) =>
  ({ sessionId: 's', kind, version, hold: null, pending: { count: 0, items: [] }, ...more })

it('says a restart that failed with nothing held once, in the row, and only its own call in the notice', async () => {
  host.getUnarchivedSession.mockResolvedValue([{ firstUtterance: 'hi' }])
  host.lifeView.mockResolvedValue(view('dormant', 1))
  host.restartSession.mockResolvedValue(undefined)
  await act(() => root.render(<Probe />))
  expect(recovery.canStartFresh).toBe(true)
  expect(row.condition).toBeNull()

  host.lifeView.mockResolvedValue(view('failed', 2, { failure: { at: null, message: 'spawn codex ENOENT' } }))
  await act(async () => { await recovery.startFresh(); await vi.advanceTimersByTimeAsync(0) })
  expect(row.condition).toMatchObject({ label: 'spawn codex ENOENT', actions: [{ label: 'transcript.condition.retry' }] })
  expect(recovery).toMatchObject({ busy: false, canStartFresh: false, error: null })

  host.restartSession.mockRejectedValue(new Error('the machine refused'))
  host.lifeView.mockResolvedValue(view('dormant', 3))
  await act(() => root.render(<span />))
  await act(() => root.render(<Probe />))
  await act(async () => { await recovery.startFresh(); await vi.advanceTimersByTimeAsync(0) })
  expect(recovery.error).toContain('the machine refused')
})

it('says why on opening a start that already failed, and offers a fresh one for the missing record', async () => {
  host.getUnarchivedSession.mockResolvedValue([{ firstUtterance: 'hi' }])
  host.lifeView.mockResolvedValue(view('failed', 4, { failure: { at: null, message: 'Agent session failed to resume thread t (exit code 1).' } }))
  await act(() => root.render(<Probe />))
  expect(row.condition).toMatchObject({ label: 'Agent session failed to resume thread t (exit code 1).' })
  expect(recovery.canStartFresh).toBe(true)
})
