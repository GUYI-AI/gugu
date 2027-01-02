// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../../support/testHarness'
import { until } from '../../../support/awaitCondition'

/** The Apps an organization starts a newcomer with: put in and stood first on the rail, once. */
const tab = (id: string, extra = {}) => ({ id, name: id, version: '1.0.0', defaultLocale: 'en-US', contributes: { tabs: [{ name: 'main', title: id, entry: 'index.html', ...extra }] } })
const machine = vi.hoisted(() => ({ extensions: [] as { id: string }[], dock: [] as string[], market: {} as Record<string, { id: string }>, asks: [] as string[] }))
const rpc = vi.hoisted(() => ({ extensions: {
  retryFirstRun: vi.fn(async () => ({ success: true })),
  list: vi.fn(async () => ({ success: true, data: { extensions: [...machine.extensions], invalid: [], dock: [...machine.dock] } })),
  // As the host answers: `return` never installs; it says whether the App asks for something.
  installFromMarket: vi.fn(async ({ ref, consent }: { ref: { extensionId: string }; consent: { kind: string; digest?: string } }) => {
    const id = ref.extensionId, asks = machine.asks.includes(id)
    if (!asks && !machine.market[id]) return { success: false, error: 'not in the market' }
    if (consent.kind === 'return') return { success: true, data: { installed: false, outcome: 'ask', id, ask: { manifestDigest: `digest-${id}`, manifest: { id, version: '1.0.0' } }, asks } }
    if (consent.digest !== `digest-${id}`) return { success: false, error: 'not what was shown' }
    machine.extensions.push(machine.market[id]!); machine.dock.push(id)
    return { success: true, data: { installed: true, outcome: 'confirmed' } }
  }),
  setDock: vi.fn(async ({ ids }: { ids: string[] }) => { machine.dock = ids; return { success: true, data: { dock: ids } } }),
} }))
const host = vi.hoisted(() => ({ kind: 'electron' }))
vi.mock('@renderer/lib/ipc', async original => ({ ...await original<object>(), rpc }))
vi.mock('../../../../apps/desktop/src/platform', async original => ({ ...await original<object>(), get platform() { return { kind: host.kind, capabilities: {} } } }))
const { i18n } = await import('../../../../apps/desktop/src/i18n')
await i18n.changeLanguage('en-US')
await import('@renderer/lib/stores/app-state')
const { followRendererSession } = await import('../../../../apps/desktop/src/lib/replica')
const { StartingApps } = await import('../../../../apps/desktop/src/components/appSlot/StartingApps')

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  harness = createReactHarness(); host.kind = 'electron'; vi.clearAllMocks()
  followRendererSession('SIGNED_IN', 'newcomer')
  Object.assign(machine, { extensions: [tab('market'), tab('notes')], dock: ['market', 'notes'], market: { calendar: tab('calendar') }, asks: ['mail'] })
})
afterEach(() => harness.cleanup())

it('installs what is missing, stands the Apps first in the order given and keeps the rest after them', async () => {
  const done = vi.fn(), given = { apps: ['calendar', 'mail', 'gone', 'notes'], done }
  await harness.render(<StartingApps useApps={() => given} />)
  await until('the Apps are set', () => done.mock.calls.length > 0)
  expect(rpc.extensions.installFromMarket.mock.calls.map(([{ ref }]) => ref.extensionId)).toEqual(['calendar', 'calendar', 'mail', 'gone'])
  expect(machine.dock).toEqual(['calendar', 'notes', 'market'])
  // `mail` waits for the person; only `gone` is still to be given.
  expect(done.mock.calls).toEqual([[['gone']]])
})

it('asks again for an App that did not go in, and moves the rail for it only once it has', async () => {
  const first = vi.fn(), retried = vi.fn()
  await harness.render(<StartingApps useApps={() => ({ apps: ['gone'], done: first })} />)
  await until('the first try is over', () => first.mock.calls.length > 0)
  expect(first).toHaveBeenCalledWith(['gone'])
  expect(rpc.extensions.setDock).not.toHaveBeenCalled()
  expect(machine.dock).toEqual(['market', 'notes'])

  // The next launch, with the network back.
  harness.cleanup(); harness = createReactHarness()
  machine.market.gone = tab('gone')
  await harness.render(<StartingApps useApps={() => ({ apps: ['gone'], done: retried })} />)
  await until('it went in', () => retried.mock.calls.length > 0)
  expect(retried).toHaveBeenCalledWith([])
  expect(machine.dock).toEqual(['gone', 'market', 'notes'])
})

it('is left for the next time when the rail could not be written', async () => {
  const done = vi.fn(), given = { apps: ['notes'], done }
  rpc.extensions.setDock.mockRejectedValueOnce(new Error('disk'))
  await harness.render(<StartingApps useApps={() => given} />)
  await until('the write was tried', () => rpc.extensions.setDock.mock.calls.length > 0)
  await new Promise(resolve => setTimeout(resolve))
  expect(done).not.toHaveBeenCalled()
})

it('does nothing on a phone and for an account given none', async () => {
  await harness.render(<StartingApps useApps={() => null} />)
  host.kind = 'capacitor'
  const given = { apps: ['notes'], done: vi.fn() }
  await harness.render(<StartingApps useApps={() => given} />)
  expect(rpc.extensions.retryFirstRun).not.toHaveBeenCalled()
})
