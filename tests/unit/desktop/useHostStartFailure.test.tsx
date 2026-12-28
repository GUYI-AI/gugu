// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LifeView } from '@/session/shared/core/sessions/session-life'
import { useHostStartFailure } from '@/components/session-watch/useHostStartFailure'

const lifeStart = vi.hoisted(() => vi.fn(async (_sessionId: string, _why: string) => undefined))
vi.mock('@/components/session-watch/sessionpage-rpc', () => ({ machineRpc: () => ({ sessions: { lifeStart } }) }))
vi.mock('@/session/renderer/localization/locale-store', () => ({ translateSessionMessage: (key: string) => key }))

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
let row: ReturnType<typeof useHostStartFailure>
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(async () => { await act(() => root.unmount()); container.remove(); vi.clearAllMocks(); vi.unstubAllGlobals() })

const raw = 'Start failed while opening the engine session: workspace routing discovery failed code=-32603'
const failed = { kind: 'failed', version: 2, failure: { at: null, message: raw, cause: { message: raw } } } as unknown as LifeView
const onError = vi.fn()
function Probe({ view }: { view: LifeView | null }) {
  row = useHostStartFailure(view, { deviceId: 'device', sessionId: 's', local: false, phoneHost: false, machine: null, onError })
  return null
}

it('says the failed start the host holds as one plain line, with the raw text kept for 详情, and retries it', async () => {
  await act(() => root.render(<Probe view={failed} />))
  expect(row.condition).toMatchObject({ code: 'start-failed', label: 'sessionError.startFailedRetry', raw,
    actions: [{ label: 'transcript.condition.retry', pending: false }] })
  const first = row.condition
  await act(() => root.render(<Probe view={{ ...failed }} />))
  expect(row.condition).toBe(first)
  await act(async () => { row.retry() })
  expect(lifeStart).toHaveBeenCalledExactlyOnceWith('s', 'retry')
})

it('has no row while the session is not held failed', async () => {
  await act(() => root.render(<Probe view={{ ...failed, kind: 'starting' }} />))
  expect(row.condition).toBeNull()
  await act(() => root.render(<Probe view={null} />))
  expect(row.condition).toBeNull()
})
