// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const refused = { data: null, error: { code: 'PGRST202' }, status: 404 }
const rpc = vi.fn((_name: string, _args: object) => Promise.resolve(refused))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: { rpc }, dataClient: {}, identityDb: {} }))
const { keepOpenPreflighted } = await import('../../../../apps/desktop/src/lib/conversationReads')

const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
const returns = (state: 'visible' | 'hidden') => { page.visibilityState = state; page.dispatchEvent(new Event('visibilitychange')) }
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('document', page); page.visibilityState = 'visible'; rpc.mockReset().mockResolvedValue(refused) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it('asks open_chat for no chat at once, and on a return to the front only after the WebView has forgotten the preflight', async () => {
  const stop = keepOpenPreflighted()
  expect(rpc.mock.calls).toEqual([['open_chat', { p_chat_id: '' }]])
  await vi.advanceTimersByTimeAsync(0)
  vi.advanceTimersByTime(60 * 60 * 1000)
  returns('hidden'); returns('visible')
  expect(rpc).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(60 * 60 * 1000)
  returns('hidden')
  expect(rpc).toHaveBeenCalledTimes(1)
  returns('visible')
  expect(rpc).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(0)
  stop()
  vi.advanceTimersByTime(3 * 60 * 60 * 1000)
  returns('visible')
  expect(rpc).toHaveBeenCalledTimes(2)
})

it('asks again on the next return when no answer came, and never twice at once', async () => {
  let settle = (_answer: typeof refused) => {}
  rpc.mockImplementation(() => new Promise(resolve => { settle = resolve }))
  const stop = keepOpenPreflighted()
  returns('hidden'); returns('visible')
  expect(rpc).toHaveBeenCalledTimes(1)
  settle({ ...refused, status: 0 })
  await vi.advanceTimersByTimeAsync(0)
  returns('hidden'); returns('visible')
  expect(rpc).toHaveBeenCalledTimes(2)
  settle(refused)
  await vi.advanceTimersByTimeAsync(0)
  returns('hidden'); returns('visible')
  expect(rpc).toHaveBeenCalledTimes(2)
  stop()
})
