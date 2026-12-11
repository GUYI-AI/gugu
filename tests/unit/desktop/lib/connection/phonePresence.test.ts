// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'

/** A phone out of the app has nobody looking: nothing hurries the socket. */
const host = vi.hoisted(() => ({ active: (_active: boolean) => {} }))
vi.mock('../../../../../apps/desktop/src/platform', () => ({ platform: {
  subscribeAppActive: (listener: (active: boolean) => void) => { host.active = listener; return () => {} },
  subscribeAppForeground: () => () => {},
} }))
vi.mock('../../../../../apps/desktop/src/lib/supabase', async () => {
  const { RealtimeClient } = await import('@supabase/supabase-js')
  return { dataClient: { realtime: new RealtimeClient('wss://backend.test/realtime/v1', { params: { apikey: 'anon' } }) } }
})

it('in the app somebody waits for the link; out of it, not; back in it, again', async () => {
  const { followConnection } = await import('../../../../../apps/desktop/src/lib/connection')
  const { link } = await import('../../../../../apps/desktop/src/lib/connection/link')
  followConnection()
  expect(link.waitedFor()).toBe(true)
  host.active(false)
  expect(link.waitedFor()).toBe(false)
  host.active(true)
  expect(link.waitedFor()).toBe(true)
})
