// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { authBoundedFetch } from '../../../../../apps/desktop/src/lib/authBoundedFetch'
import { link } from '../../../../../apps/desktop/src/lib/connection/link'
import { AwaitingNetwork } from '../../../../../apps/desktop/src/components/connection/LinkDown'
import { followRendererSession, queryClient, replica, useReplica, type Replica } from '../../../../../apps/desktop/src/lib/replica'
import { freshLink } from '../../../../support/freshLink'
import { createReactHarness, renderWithAppProviders } from '../../../../support/testHarness'

/**
 * @@@asked-for over the real link: no socket ever opens (a network that lets HTTP through and no WebSocket), so only an
 * ordinary request can find the backend answering again. What a person asks for is that request; nothing goes by itself.
 */
const backend = { up: true, asked: [] as string[], hung: null as null | Array<(error: Error) => void> }
const read = (name: string) => async () => (await authBoundedFetch(`${getSupabaseUrl()}/rest/v1/${name}`)).text()
let models = 0
const model = (name: string, more: object = {}) => replica({ name: `${name}-${++models}`, scope: 'account', read: read(name), ...more } as never) as unknown as Replica<[], string>
let harness: ReturnType<typeof createReactHarness>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  freshLink(); followRendererSession('SIGNED_IN', 'me'); harness = createReactHarness()
  Object.assign(backend, { up: true, asked: [], hung: null })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    backend.asked.push(String(input).split('/').at(-1)!)
    if (backend.hung) await new Promise((_, reject) => backend.hung!.push(reject))
    if (!backend.up) throw new TypeError('Failed to fetch')
    return new Response(`${String(input).split('/').at(-1)} read`, { status: 200 })
  }))
})
afterEach(() => { harness.cleanup(); queryClient.clear(); freshLink(); vi.useRealTimers(); vi.unstubAllGlobals() })

function Page({ of, readers = 1 }: { of: Replica<[], string>; readers?: number }) { return <>{Array.from({ length: readers }, (_, i) => <Reader key={i} of={of} />)}</> }
function Reader({ of }: { of: Replica<[], string> }) {
  const reading = useReplica(of, [])
  if (reading.state === 'error') return <button onClick={() => void reading.retry?.()}>{`failed: ${reading.error.message}`}</button>
  return reading.state === 'value' ? <p>{reading.value}</p> : <AwaitingNetwork><i>loading</i></AwaitingNetwork>
}
const show = (...pages: { of: Replica<[], string>; readers?: number }[]) => renderWithAppProviders(harness, <>{pages.map(page => <Page key={page.of.name} {...page} />)}</>)
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const waiting = () => harness.container.querySelectorAll('[data-testid="awaiting-network"]').length
const asked = () => backend.asked.splice(0)

it('the read that finds the link down says that it waits for the network, not its own failure; nothing more goes by itself', async () => {
  backend.up = false
  const page = model('page', { refreshEvery: 10_000 })
  await show({ of: page })
  await pass(2_000) // @@@shown-down
  expect(link.state()).toBe('down')
  expect([waiting(), harness.container.querySelector('button')]).toEqual([1, null])
  await pass(30 * 60_000)
  expect(asked()).toEqual(['page'])
})

it('down, and another page is opened: read once for its four readers, not again while it shows, once when it is opened again', async () => {
  backend.up = false
  await show({ of: model('first') })
  await pass(2_000) // @@@shown-down
  asked()
  const page = model('page')
  await show({ of: page, readers: 4 })
  await pass(0)
  expect([asked(), waiting()]).toEqual([['page'], 4])
  await show({ of: page, readers: 4 })
  await pass(10 * 60_000)
  expect(asked()).toEqual([])
  await show()
  await show({ of: page, readers: 4 })
  await pass(0)
  expect(asked()).toEqual(['page'])
})

it('the backend answers again and a page is opened: its read is the proof, and what waited is read once, with it', async () => {
  backend.up = false
  const first = model('first')
  await show({ of: first })
  await pass(0)
  asked()
  backend.up = true
  await pass(30 * 60_000)
  expect([asked(), link.state()]).toEqual([[], 'down'])
  await show({ of: first }, { of: model('page') })
  await pass(0)
  expect(link.state()).toBe('up')
  expect(asked()).toEqual(['page', 'first'])
  expect(harness.container.textContent).toBe('first readpage read')
  await pass(60_000)
  expect(asked()).toEqual([])
})

it('a retry, a refresh and an awaited read go while it is down; a failed one waits, and is answered on the return', async () => {
  backend.up = false
  const page = model('page'), other = model('other')
  await show({ of: page })
  await pass(0)
  asked()
  void page.refresh()
  await pass(0)
  expect(asked()).toEqual(['page'])
  const got = other.fetch()
  await pass(0)
  expect(asked()).toEqual(['other'])
  backend.up = true
  void page.refresh()
  await pass(0)
  await expect(got).resolves.toBe('other read')
  expect(asked().sort()).toEqual(['other', 'page'])
})

it('one reader that changes what it looks at: each new key is read once, whatever it was', async () => {
  backend.up = false
  const preview = replica({ name: `preview-${++models}`, scope: 'account', keep: 0, read: async (_owner: string, to: string) => read(to)() })
  function Preview({ to }: { to: string }) { return <p>{useReplica(preview, [to]).state}</p> }
  const look = async (to: string) => { await renderWithAppProviders(harness, <Preview to={to} />); await pass(0); return asked() }
  expect(await look('ann')).toEqual(['ann'])
  expect(link.state()).toBe('down')
  expect(await look('bob')).toEqual(['bob'])
  expect(await look('bob')).toEqual([])
  expect(await look('cat')).toEqual(['cat'])
  await pass(10 * 60_000)
  expect(asked()).toEqual([])
})

it('the link is back while a read asked for before is still out: it fails with the old connection and is read once more, at once', async () => {
  backend.up = false
  await read('anything')().catch(() => undefined)
  asked()
  const page = model('page'), hung: Array<(error: Error) => void> = backend.hung = []
  await show({ of: page })
  await pass(0)
  expect(asked()).toEqual(['page'])
  Object.assign(backend, { up: true, hung: null })
  await act(async () => link.socketOpened())
  await pass(0)
  expect(asked()).toEqual([])
  await act(async () => hung[0]!(new TypeError('Failed to fetch')))
  await pass(0)
  expect(asked()).toEqual(['page'])
  expect(harness.container.textContent).toBe('page read')
  await pass(60_000)
  expect(asked()).toEqual([])
})
