// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const rpc = vi.fn((_name: string, _args: object) => Promise.resolve({ data: null, error: { code: 'PGRST202' } }))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: { rpc }, dataClient: {}, identityDb: {} }))
const { keepOpenPreflighted } = await import('../../../../apps/desktop/src/lib/conversationReads')

const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
const returns = (state: 'visible' | 'hidden') => { page.visibilityState = state; page.dispatchEvent(new Event('visibilitychange')) }
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('document', page); page.visibilityState = 'visible'; rpc.mockClear() })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it('asks open_chat with nothing at once, and on a return to the front only after the browser has forgotten the preflight', () => {
  const stop = keepOpenPreflighted()
  expect(rpc.mock.calls).toEqual([['open_chat', {}]])
  vi.advanceTimersByTime(60 * 60 * 1000)
  returns('hidden'); returns('visible')
  expect(rpc).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(60 * 60 * 1000)
  returns('hidden')
  expect(rpc).toHaveBeenCalledTimes(1)
  returns('visible')
  expect(rpc).toHaveBeenCalledTimes(2)
  stop()
  vi.advanceTimersByTime(3 * 60 * 60 * 1000)
  returns('visible')
  expect(rpc).toHaveBeenCalledTimes(2)
})
