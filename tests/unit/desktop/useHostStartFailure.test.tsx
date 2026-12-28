// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LifeView } from '@/session/shared/core/sessions/session-life'
import { heldByFailedStart, useHostStartFailure } from '@/components/session-watch/useHostStartFailure'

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

const raw = 'Start failed while opening the engine session: workspace routing discovery timed out code=-32603'
const failure = (message: string) => ({ kind: 'failed', version: 2, failure: { at: null, message, cause: { message } } }) as unknown as LifeView
const failed = failure(raw)
const onError = vi.fn()
function Probe({ view }: { view: LifeView | null }) {
  row = useHostStartFailure(view, { deviceId: 'device', sessionId: 's', local: false, phoneHost: false, machine: null, onError })
  return null
}

it('says a start that could not reach ChatGPT, with the raw text kept for 详情, and retries it', async () => {
  await act(() => root.render(<Probe view={failed} />))
  expect(row.condition).toMatchObject({ code: 'start-failed', label: 'sessionError.chatgptUnreachable', raw,
    actions: [{ label: 'transcript.condition.retry', pending: false }] })
  const first = row.condition
  await act(() => root.render(<Probe view={{ ...failed }} />))
  expect(row.condition).toBe(first)
  await act(async () => { row.retry() })
  expect(lifeStart).toHaveBeenCalledExactlyOnceWith('s', 'retry')
})

it('says any other failed start as raised, with nothing behind 详情', async () => {
  const sandbox = 'The sandbox needs: sudo apt-get install bubblewrap'
  await act(() => root.render(<Probe view={failure(sandbox)} />))
  expect(row.condition).toMatchObject({ label: sandbox })
  expect(row.condition).not.toHaveProperty('raw')
})

it('has no row while the session is not held failed', async () => {
  await act(() => root.render(<Probe view={{ ...failed, kind: 'starting' }} />))
  expect(row.condition).toBeNull()
  await act(() => root.render(<Probe view={null} />))
  expect(row.condition).toBeNull()
})

it('knows a timeline draws a message a failed start holds', () => {
  const turns = (delivery?: object) => [{ items: [{ kind: 'message', _meta: delivery ? { guguDelivery: delivery } : undefined }] }] as unknown as Parameters<typeof heldByFailedStart>[0]
  expect(heldByFailedStart(turns({ state: 'awaiting-choice', returnable: true }))).toBe(true)
  expect(heldByFailedStart(turns({ state: 'receiving' }))).toBe(false)
  expect(heldByFailedStart(turns())).toBe(false)
})
