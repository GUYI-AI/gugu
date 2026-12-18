// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resetServer, server } from '../../../../support/realtimeServer'
import { freshLink } from '../../../../support/freshLink'
import { fakeAccount, memoryStorage } from '../../store/chatOutboxHarness'

/** The outbox over the document's real connection: what was not sent goes when the link is back, before any channel stands. */
vi.mock('../../../../../apps/desktop/src/lib/supabase', async () => (await import('../sync/account')).supabaseMock())
vi.mock('../../../../../apps/desktop/src/platform/desktopIpc', () => ({ desktopIpc: () => undefined, machineShellIpc: () => null }))

const { publishRendererSession } = await import('../../../../../apps/desktop/src/lib/sessionPublication')
const { followConnection, listen, stands } = await import('../../../../../apps/desktop/src/lib/connection')
const { createOutbox } = await import('../../../../../apps/desktop/src/lib/outbox/core')
const { link } = await import('../../../../../apps/desktop/src/lib/connection/link')

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** Steps virtual time until `happened`; a regression that stops it fails here, naming it, instead of stepping for good.
 * The socket's turns come 10 s apart at the longest while nothing else asks, so 15 s holds at least one. */
async function until(happened: () => boolean, what: string, withinMs = 15_000): Promise<void> {
  const deadline = Date.now() + withinMs
  while (!happened()) {
    if (Date.now() >= deadline) throw new Error(`${what}: not within ${withinMs} ms`)
    await wait(1)
  }
}
let stop = () => {}
beforeEach(async () => {
  resetServer(); freshLink()
  publishRendererSession('SIGNED_IN', { access_token: 't1', user: { id: 'me' }, expires_at: Math.floor(Date.now() / 1_000) + 360_000 } as never)
  followConnection()
  stop = listen('chat:1', '*', () => undefined)
  await wait(1_000)
})
afterEach(async () => { stop(); await wait(2_000); vi.useRealTimers() })

it('not sent while the server was away: sent in the moment it is reached again (@@@probe), with no channel answered yet', async () => {
  let answers = true
  const sent: { at: number; stood: boolean }[] = []
  const box = createOutbox({ storage: memoryStorage(), account: fakeAccount('me') })
  // Reached again: the link comes back on whichever turn finds the server first, a socket or a probe (one asked just
  // before the server returned may be answered after it did, as a real one can be).
  const back: { at: number | null } = { at: null }
  let stopBack = () => {}
  try {
    box.register({ name: 'note', lane: () => 'notes', async send() {
      if (!answers) throw new TypeError('Failed to fetch')
      sent.push({ at: Date.now(), stood: stands('chat:1') })
    } })
    expect(stands('chat:1')).toBe(true)

    server.reachable = 'refuses'; answers = false
    server.sockets.at(-1)!.drop()
    await box.enqueue('note', { text: 'hi' }, { id: 'n1' })
    await wait(40_000)
    expect(box.items()[0]?.state).toBe('failed')

    stopBack = link.onBack(() => { back.at ??= Date.now() })
    server.reachable = 'yes'; answers = true
    const returned = Date.now()
    await until(() => back.at !== null, 'the link back after the server returned')
    await wait(server.latency)
    expect(back.at).toBeGreaterThan(returned)
    expect(sent).toEqual([{ at: back.at, stood: false }])
    expect(box.items()).toEqual([])
  } finally {
    stopBack()
    box.dispose()
  }
})

it('the server back while a probe is out: the answer of that probe is the link back, and the write goes in that moment', async () => {
  let answers = true
  const sent: number[] = []
  const box = createOutbox({ storage: memoryStorage(), account: fakeAccount('me') })
  const back: { at: number | null } = { at: null }
  let stopBack = () => {}
  try {
    box.register({ name: 'note', lane: () => 'notes', async send() {
      if (!answers) throw new TypeError('Failed to fetch')
      sent.push(Date.now())
    } })
    server.reachable = 'refuses'; answers = false
    server.sockets.at(-1)!.drop()
    await box.enqueue('note', { text: 'hi' }, { id: 'n1' })
    await wait(40_000)
    const probes = server.probes
    await until(() => server.probes !== probes, 'a probe turn while the server refuses')
    const asked = Date.now()
    await wait(server.latency / 2)
    stopBack = link.onBack(() => { back.at ??= Date.now() })
    server.reachable = 'yes'; answers = true
    await until(() => back.at !== null, 'the link back by that probe')
    await wait(server.latency)
    // That probe's own answer (asked within the last millisecond step): the server it reached had come back meanwhile.
    expect(back.at! - asked).toBeGreaterThan(server.latency / 2)
    expect(back.at! - asked).toBeLessThanOrEqual(server.latency)
    expect(sent).toEqual([back.at])
  } finally {
    stopBack()
    box.dispose()
  }
})

it('a try still out when the link comes back goes with the old connection: sent again in that moment, once, and no try is counted', async () => {
  const died: Array<() => void> = []
  const times: number[] = [], taken: string[] = []
  let swallowed = false, fails = true
  const box = createOutbox({ storage: memoryStorage(), account: fakeAccount('me') })
  box.register({ name: 'note', lane: () => 'notes', async send(item) {
    times.push(Date.now())
    if (swallowed) await new Promise((_, reject) => died.push(() => reject(new TypeError('Failed to fetch'))))
    if (fails) throw new TypeError('Failed to fetch')
    taken.push(item.id)
  } })
  server.reachable = 'refuses'
  server.sockets.at(-1)!.drop()
  await box.enqueue('note', { text: 'hi' }, { id: 'n1' })
  await wait(2_000)
  swallowed = true // the third try hangs
  await wait(5_000)
  expect(times).toHaveLength(3)

  server.reachable = 'yes'; swallowed = false; fails = false
  const before = server.sockets.length
  while (server.sockets.length === before) await wait(1)
  await wait(500)
  expect([stands('chat:1'), times.length, box.items()[0]?.state]).toEqual([true, 3, 'sending'])
  const at = Date.now()
  died[0]!()
  await wait(0)
  expect(times.slice(3)).toEqual([at])
  expect([taken, box.items()]).toEqual([['n1'], []])
  await wait(60_000)
  expect(times).toHaveLength(4)
  box.dispose()
})

it('the same, and the backend still does not take it: the clock goes on from where it was', async () => {
  let die = () => {}
  const times: number[] = []
  const box = createOutbox({ storage: memoryStorage(), account: fakeAccount('me') })
  box.register({ name: 'note', lane: () => 'notes', async send() {
    times.push(Date.now())
    if (times.length === 1) await new Promise<void>(resolve => { die = resolve })
    throw new TypeError('Failed to fetch')
  } })
  server.reachable = 'refuses'
  server.sockets.at(-1)!.drop()
  await box.enqueue('note', { text: 'hi' }, { id: 'n1' })
  server.reachable = 'yes'
  while (!stands('chat:1')) await wait(1)
  const at = Date.now()
  die()
  await wait(40_000)
  expect(times.slice(1).map(time => Math.round((time - at) / 1_000))).toEqual([0, 1, 5, 20])
  expect(box.items()[0]?.state).toBe('failed')
  box.dispose()
})
