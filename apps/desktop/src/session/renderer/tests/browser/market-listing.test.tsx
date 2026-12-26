// The connector and skill markets load, count, page and keep their place the same way (@@@market-listing).
import { act, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { CatalogApp } from '@/components/connections/connected-app-catalog'
import { followRendererSession, queryClient, readToldAgain, replicaAccount } from '@/lib/replica'
import { ConnectorMarketCatalog, connectorPlace } from '@renderer/features/apps/panel/connector-market-catalog'
import { MarketShell } from '@renderer/features/apps/panel/market-rail'
import { SkillMarket } from '@renderer/features/apps/skill-market/SkillMarket'
import { skillPlace } from '@renderer/features/apps/skill-market/skill-market'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMainCatalog'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@renderer/features/apps/panel/app-store.css'

vi.mock('@renderer/features/library/library-host', async original => ({
  ...await original<object>(), libraryHostOf: () => ({ skillLibrary: { list: async () => [] }, mcpLibrary: { list: async () => [] } }),
}))
vi.mock('@renderer/features/mcp/components/use-mcp-library', () => ({ useMcpLibrary: () => ({ servers: [], hasData: true }) }))
vi.mock('@/platform', async original => {
  const real = await original<{ platform: { capabilities: object } }>()
  return { ...real, platform: { ...real.platform, capabilities: { ...real.platform.capabilities, agentRuntime: true } } }
})

const COUNTS: Record<string, number> = { all: 300, official: 60, office: 10, writing: 10, design: 10, dev: 120, data: 10, marketing: 10, media: 10, research: 10 }
const FOUND = 130
const row = (of: string, n: number) => ({ id: `o/r/${of}-${n}`, source: 'o/r', skill: `${of}-${n}`, name: `${of}-${n}`, installs: 1000 - n, official: false })
const builtin = (id: string, state: CatalogApp['state'], categoryId: string) =>
  ({ id, name: id, description: `${id} connector`, saved: state === 'connected', state, catalog: { categoryId } }) as unknown as CatalogApp

/** `renewed`: skills.sh has one more hit, at the top. */
let renewed: boolean, asked: string[], down: boolean, open: (tab: string) => void, setApps: (apps: CatalogApp[]) => void
let harness: ReturnType<typeof createReactHarness>
/** The server a person typed, as the preload exposes it (@@@own-server): changing it relaunches the app. */
const host = globalThis as { guguOwnServer?: { url: string; anonKey: string } }
function Markets() {
  const [tab, setTab] = useState('none'), [apps, set] = useState<CatalogApp[]>([])
  open = setTab; setApps = set
  return <div className="mk"><MarketShell tabs={null}>
    {tab === 'skills' && <SkillMarket onOpen={() => {}} onBack={() => {}} />}
    {tab === 'connectors' && <ConnectorMarketCatalog apps={apps} open={() => {}} icon={() => null} />}
  </MarketShell></div>
}
const q = (selector: string) => harness.container.querySelector<HTMLElement>(selector)
const names = () => [...harness.container.querySelectorAll('.mk-market-row .font-semibold')].map(one => one.textContent)
const rail = () => [...harness.container.querySelectorAll('.mk-rail-row')].map(one => one.textContent)
const top = () => Math.round(harness.container.scrollTop)
const doing = (what: () => void) => act(async () => { what() })
const settle = (ms = 500) => act(async () => { await new Promise(done => setTimeout(done, ms)) })
const toEnd = () => doing(() => { harness.container.scrollTop = harness.container.scrollHeight })
const listed = (first: string, count: number) => until(`${count} rows from ${first}`, () => names()[0] === first && names().length === count)
/** Every distinct first row drawn while `what` settles; '-' = no rows on a frame. `last`: the row a change ends on, awaited
 * however long its read takes; without it nothing is to change, and the frames of 700 ms show that. */
async function framesOf(what: () => void, last?: string) {
  const seen: string[] = []
  let on = true
  const look = () => { if (!on) return; const now = names()[0] ?? '-'; if (seen.at(-1) !== now) seen.push(now); requestAnimationFrame(look) }
  // act would draw only the last frame.
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  env.IS_REACT_ACT_ENVIRONMENT = false
  try {
    what(); look()
    if (last) await until(`${last} drawn`, () => names()[0] === last)
    await new Promise(done => setTimeout(done, last ? 100 : 700))
  } finally { on = false; env.IS_REACT_ACT_ENVIRONMENT = true }
  return seen
}

beforeEach(async () => {
  asked = []; down = false; renewed = false
  skillPlace.reset(); connectorPlace.reset()
  const real = window.fetch.bind(window)
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), location.href)
    if (!url.pathname.endsWith('/skill-market')) return real(input, init)
    const ask = url.searchParams, of = ask.get('category') ?? ask.get('q')!, offset = Number(ask.get('offset')), limit = Number(ask.get('limit') ?? 60)
    asked.push(`${of}:${offset}`)
    await new Promise(done => setTimeout(done, 100))
    if (down) throw new TypeError('Failed to fetch')
    const total = ask.get('op') === 'search' ? FOUND : COUNTS[of]!
    const from = url.host === 'own.test' ? `own-${of}` : of
    const items = Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, i) => row(from, offset + i))
    if (renewed && ask.get('op') === 'search') items.unshift(row('new', 0))
    return Response.json(ask.get('op') === 'search' ? { items, stale: false } : { items, total, counts: COUNTS })
  })
  await page.viewport(1100, 700)
  harness = createReactHarness()
  Object.assign(harness.container.style, { height: '700px', overflowY: 'auto' })
  await renderWithAppProviders(harness, <Markets />)
})
afterEach(async () => { delete host.guguOwnServer; await harness.cleanup(); vi.unstubAllGlobals(); localStorage.clear() })

describe('the skill market', () => {
  beforeEach(async () => { await doing(() => open('skills')); await listed('all-0', 48) })

  it('starts another category at its top with one request, and comes back to a category where it was left', async () => {
    await toEnd(); await until('two pages', () => names().length === 96); await settle()
    const left = top()
    expect(left).toBeGreaterThan(300)
    asked = []
    await doing(() => skillPlace.browse('dev')); await listed('dev-0', 48); await settle()
    expect(top()).toBe(0)
    expect(asked).toEqual(['dev:0'])
    await doing(() => skillPlace.browse('all'))
    expect(names()).toHaveLength(96)
    expect(top()).toBe(left)
    // The same after another tab.
    await doing(() => open('none')); await settle(100); await doing(() => open('skills'))
    expect(names()).toHaveLength(96)
    expect(top()).toBe(left)
    expect(asked).toEqual(['dev:0'])
  })

  it('shows how many each category holds, the same while searching and when a category cannot be read', async () => {
    const numbers = rail()
    expect(numbers.map(text => Number(/\d+$/.exec(text!)?.[0]))).toEqual(Object.values(COUNTS))
    await doing(() => skillPlace.search('pdf')); await listed('pdf-0', 48)
    expect(rail()).toEqual(numbers)
    down = true
    await doing(() => skillPlace.browse('media')); await until('the failure', () => !!q('[role="alert"]'))
    expect(rail()).toEqual(numbers)
  })

  it('searches everything without a blank frame, pages past 60, and clears back to the category', async () => {
    await doing(() => skillPlace.browse('dev')); await listed('dev-0', 48)
    asked = []
    expect(await framesOf(() => skillPlace.search('p'))).toEqual(['dev-0'])
    expect(asked).toEqual([])
    expect(await framesOf(() => skillPlace.search('pdf'), 'pdf-0')).toEqual(['dev-0', 'pdf-0'])
    expect(q('[data-testid="skill-market-chip-all"]')!.getAttribute('aria-current')).toBe('true')
    for (const count of [96, FOUND]) { await toEnd(); await until(`${count} found`, () => names().length === count) }
    await settle()
    expect(asked).toEqual(['pdf:0'])
    expect(await framesOf(() => skillPlace.search(''), 'dev-0')).toEqual(['pdf-0', 'dev-0'])
    expect(top()).toBe(0)
  })

  it('says a search that cannot be read instead of other rows, and reads it when the link is back', async () => {
    down = true
    await doing(() => skillPlace.search('zz')); await until('the failure', () => !!q('[role="alert"]'))
    expect(names()).toEqual([])
    down = false
    await act(async () => { await readToldAgain(undefined) })
    await listed('zz-0', 48)
    expect(q('[role="alert"]')).toBeNull()
  })

  it('keeps rows whose refresh failed, says so, and reads again on retry', async () => {
    down = true
    await doing(() => { void queryClient.invalidateQueries({ queryKey: ['skillMarketPage'] }) })
    await until('the failure', () => !!q('[role="alert"]'))
    expect(names()).toHaveLength(48)
    down = false
    await doing(() => q('[role="alert"] button')!.click())
    await until('it is current again', () => !q('[role="alert"]'))
    expect(names()).toHaveLength(48)
  })

  it('comes back to many pages without reading them again within the hour, and reads each once after it', async () => {
    for (const count of [96, 144, 192, 240, 288, 300]) { await toEnd(); await until(`${count} rows`, () => names().length === count) }
    await toEnd(); await settle(200)
    const left = top(), now = Date.now
    let later = 11 * 60_000
    vi.spyOn(Date, 'now').mockImplementation(() => now() + later)
    asked = []
    await doing(() => open('none')); await doing(() => open('skills')); await settle(300)
    expect(asked).toEqual([])
    later = 61 * 60_000
    await doing(() => open('none')); await doing(() => open('skills')); await settle(300)
    expect(asked.toSorted()).toEqual(['all:0', 'all:144', 'all:192', 'all:240', 'all:288', 'all:48', 'all:96'])
    expect([names().length, top()]).toEqual([300, left])
  })

  it('lists one answer when a search it still holds is read again and has changed: nothing twice, nothing left out', async () => {
    await doing(() => skillPlace.search('pdf')); await listed('pdf-0', 48)
    for (const count of [96, FOUND]) { await toEnd(); await until(`${count} found`, () => names().length === count) }
    const now = Date.now
    vi.spyOn(Date, 'now').mockImplementation(() => now() + 61 * 60_000)
    asked = []; renewed = true
    await doing(() => open('none')); await doing(() => open('skills'))
    await until('the new answer', () => names()[0] === 'new-0'); await settle()
    expect(names()).toEqual(['new-0', ...Array.from({ length: FOUND }, (_, i) => `pdf-${i}`)])
    // `all` for the categories' numbers.
    expect(asked.toSorted()).toEqual(['all:0', 'pdf:0'])
  })

  it('draws the last first page after a restart, kept for this account and server only', async () => {
    await toEnd(); await until('two pages', () => names().length === 96)
    await doing(() => skillPlace.search('pdf')); await listed('pdf-0', 48)
    const id = replicaAccount().id!, block = `gugu.readModel.v1:${id}`
    const kept = localStorage.getItem(block)!
    const keys = Object.values(JSON.parse(kept) as Record<string, { key: unknown[] }>).map(entry => entry.key).filter(([name]) => name === 'skillMarketPage')
    expect(keys).toEqual([['skillMarketPage', id, expect.stringMatching(/^http/), 'all', '', 0]])
    // Another person signs in on this device: nothing of the first one's is left.
    await doing(() => { open('none'); followRendererSession('SIGNED_IN', 'someone-else') })
    expect(localStorage.getItem(block)).toBeNull()
    expect(skillPlace.query).toBe('')
    // A new start of the first account, offline.
    localStorage.setItem(block, kept)
    down = true
    await doing(() => followRendererSession('SIGNED_IN', id))
    await doing(() => open('skills'))
    expect(names()).toHaveLength(48)
    expect(names()[0]).toBe('all-0')
  })

  it('draws nothing of the old server when the same account starts on another one', async () => {
    const id = replicaAccount().id!, block = `gugu.readModel.v1:${id}`, kept = localStorage.getItem(block)!
    /** The app starts again with what the last run kept. */
    const restart = (server?: string) => doing(() => {
      open('none'); followRendererSession('SIGNED_IN', 'someone-else')
      if (server) host.guguOwnServer = { url: server, anonKey: 'k' }
      else delete host.guguOwnServer
      localStorage.setItem(block, kept)
      followRendererSession('SIGNED_IN', id)
    })
    await restart()
    expect(await framesOf(() => open('skills'), 'all-0')).toEqual(['-', 'all-0'])
    asked = []
    await restart('https://own.test')
    // Every frame until the new server answers: no row, then its own.
    expect(await framesOf(() => open('skills'), 'own-all-0')).toEqual(['-', 'own-all-0'])
    expect(asked).toEqual(['all:0'])
  })
})

describe('the connector market', () => {
  const two = [builtin('alpha', 'notConnected', 'work'), builtin('beta', 'notConnected', 'work'), builtin('gamma', 'connected', 'work')]
  beforeEach(async () => {
    await doing(() => { setApps(two); open('connectors') })
    await until('the directory is listed', () => names().length === 48 && /\d/.test(rail()[0] ?? ''))
  })

  it('starts another category at its top, and comes back to one where it was left', async () => {
    await toEnd(); await until('two pages', () => names().length === 96); await settle(200)
    const left = top()
    await doing(() => connectorPlace.browse('dev')); await settle(200)
    expect([names().length, top()]).toEqual([48, 0])
    await doing(() => open('none')); await settle(100); await doing(() => open('connectors'))
    expect(q('[data-testid="connector-market-chip-dev"]')!.getAttribute('aria-current')).toBe('true')
    await doing(() => connectorPlace.browse('all'))
    expect([names().length, top()]).toEqual([96, left])
  })

  it('counts the whole catalog whatever is searched, and searches all of it by what is shown', async () => {
    const numbers = rail()
    const [all, ...each] = numbers.map(text => Number(/\d+$/.exec(text!)![0]))
    expect(each.reduce((sum, one) => sum + one, 0)).toBe(all)
    await doing(() => connectorPlace.browse('mail'))
    await doing(() => connectorPlace.search('github'))
    expect(names()[0]).toMatch(/github/i)
    expect(names().length).toBeLessThan(20)
    expect(rail()).toEqual(numbers)
    await doing(() => connectorPlace.search('qqzzx'))
    expect(q('.mk-empty')).not.toBeNull()
    expect(rail()).toEqual(numbers)
    await doing(() => connectorPlace.search(''))
    expect(q('[data-testid="connector-market-chip-mail"]')!.getAttribute('aria-current')).toBe('true')
  })

  it('leaves a connector where it stands when it is connected, and puts it first the next time', async () => {
    expect(names().slice(0, 3)).toEqual(['gamma', 'alpha', 'beta'])
    await doing(() => setApps([two[0]!, builtin('beta', 'connected', 'work'), two[2]!]))
    expect(names().slice(0, 3)).toEqual(['gamma', 'alpha', 'beta'])
    await doing(() => open('none')); await doing(() => open('connectors'))
    expect(names().slice(0, 3)).toEqual(['beta', 'gamma', 'alpha'])
  })
})
