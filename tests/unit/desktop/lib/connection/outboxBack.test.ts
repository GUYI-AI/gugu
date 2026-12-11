// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resetServer, server } from '../../../../support/realtimeServer'
import { freshLink } from '../../../../support/freshLink'
import { fakeAccount, memoryStorage } from '../../store/chatOutboxHarness'

/** The outbox over the document's real connection: what was not sent goes when the link is back, before any channel stands. */
vi.mock('../../../../../apps/desktop/src/lib/supabase', async () => (await import('../sync/account')).supabaseMock())
vi.mock('../../../../../apps/desktop/src/platform/desktopIpc', () => ({ desktopIpc: () => undefined }))

const { publishRendererSession } = await import('../../../../../apps/desktop/src/lib/sessionPublication')
const { followConnection, listen, stands } = await import('../../../../../apps/desktop/src/lib/connection')
const { createOutbox } = await import('../../../../../apps/desktop/src/lib/outbox/core')

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
let stop = () => {}
beforeEach(async () => {
  resetServer(); freshLink()
  publishRendererSession('SIGNED_IN', { access_token: 't1', user: { id: 'me' }, expires_at: Math.floor(Date.now() / 1_000) + 360_000 } as never)
  followConnection()
  stop = listen('chat:1', '*', () => undefined)
  await wait(1_000)
})
afterEach(async () => { stop(); await wait(2_000); vi.useRealTimers() })

it('not sent while the server was away: sent in the moment a socket opens, with no channel answered yet', async () => {
  let answers = true
  const sent: { opened: boolean; stood: boolean }[] = []
  const box = createOutbox({ storage: memoryStorage(), account: fakeAccount('me') })
  box.register({ name: 'note', lane: () => 'notes', async send() {
    if (!answers) throw new TypeError('Failed to fetch')
    sent.push({ opened: server.sockets.at(-1)!.readyState === 1, stood: stands('chat:1') })
  } })
  expect(stands('chat:1')).toBe(true)

  server.reachable = 'refuses'; answers = false
  server.sockets.at(-1)!.drop()
  await box.enqueue('note', { text: 'hi' }, { id: 'n1' })
  await wait(40_000)
  expect(box.items()[0]?.state).toBe('failed')

  server.reachable = 'yes'; answers = true
  const before = server.sockets.length
  while (server.sockets.length === before) await wait(1)
  await wait(server.latency)
  expect(sent).toEqual([{ opened: true, stood: false }])
  expect(box.items()).toEqual([])
  box.dispose()
})
