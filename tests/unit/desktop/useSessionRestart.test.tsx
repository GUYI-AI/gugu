// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useSessionRestart } from '@/components/session-watch/useSessionRestart'

const host = vi.hoisted(() => ({ lifeView: vi.fn(), getUnarchivedSession: vi.fn(), restartSession: vi.fn() }))
vi.mock('@/components/session-watch/sessionpage-rpc', () => ({ machineRpc: () => ({ sessions: host }) }))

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
function Probe() {
  recovery = useSessionRestart({ deviceId: 'd', projectId: 'p', sessionId: 's', missing: true, online: true, local: false, onReady: () => {} })
  return null
}

const dormant = { kind: 'dormant', version: 1, hold: null, pending: { count: 0 } }

it('leaves a start the host holds as failed to the conversation row, and says only what its own call raised', async () => {
  host.getUnarchivedSession.mockResolvedValue([{ firstUtterance: 'hi' }])
  host.lifeView.mockResolvedValue(dormant)
  host.restartSession.mockResolvedValue(undefined)
  await act(() => root.render(<Probe />))
  expect(recovery.canStartFresh).toBe(true)

  host.lifeView.mockResolvedValue({ kind: 'failed', version: 2, failure: { message: 'spawn codex ENOENT' }, pending: { count: 1 } })
  await act(async () => { await recovery.startFresh(); await vi.advanceTimersByTimeAsync(0) })
  expect(recovery).toMatchObject({ busy: false, canStartFresh: false, error: null })

  host.lifeView.mockResolvedValue(dormant)
  host.restartSession.mockRejectedValue(new Error('the machine refused'))
  await act(() => root.render(<span />))
  await act(() => root.render(<Probe />))
  await act(async () => { await recovery.startFresh(); await vi.advanceTimersByTimeAsync(0) })
  expect(recovery.error).toContain('the machine refused')
})
