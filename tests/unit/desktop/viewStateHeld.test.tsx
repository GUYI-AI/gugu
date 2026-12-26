// @vitest-environment jsdom
// The desktop's view state is read over the session host's RPC, the way it is written, before the account is drawn. Until
// it is here nothing is written: a node is written whole from memory, so a write over entries not read would erase them.
import React from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { DEVICE_PREFERENCES_FACTORY } from '../../../apps/desktop/shared/device-preferences'

const logout = vi.hoisted(() => vi.fn())
vi.mock('../../../apps/desktop/src/store/auth', () => ({ useAuth: () => ({ logout }) }))

const ui = { 'workspace:acc/ui': { left: 300, inner: 290 }, 'view:acc/c1/draft': { text: 'unsent', mentions: [] } }
type Link = (state: string) => void
const unreachable = () => Object.assign(new Error('link lost'), { code: 'unreachable' })

/** A desktop start signed in last as `acc`; `answer` is what the host says to `viewState.getAll`. */
async function desktop(answer: () => Promise<unknown>) {
  localStorage.clear()
  localStorage.setItem('gugu.readModel.v1.account', 'acc')
  vi.resetModules()
  const calls: Array<[string, ...unknown[]]> = []
  const links = new Set<Link>()
  let linkState = 'connecting'
  const invoke = vi.fn((channel: string, ...args: unknown[]) => {
    calls.push([channel, ...args])
    return channel === 'viewState.getAll' ? answer() : Promise.resolve({ success: true })
  })
  let home: unknown = { accountId: 'acc', deviceId: null, down: false }
  let homeChanged: (next: unknown) => void = () => {}
  vi.stubGlobal('guguFirstFrame', { devicePreferences: DEVICE_PREFERENCES_FACTORY })
  vi.stubGlobal('electronAPI', {
    invoke: (channel: string) => channel === 'account-process:home' ? Promise.resolve(home) : Promise.reject(new Error(channel)),
    eventOn: (channel: string, listener: (data: unknown) => void) => { if (channel === 'account-process:home') homeChanged = listener; return () => {} },
  })
  vi.stubGlobal('__GUGU_TASK_HOST_BRIDGE__', { invoke, eventOn: () => () => {}, eventSend: () => {},
    connection: { state: () => linkState, onStateChange: (listener: Link) => { links.add(listener); return () => links.delete(listener) } } })
  const workspace = await import('../../../apps/desktop/src/lib/workspace/workspace')
  const { viewStateCache } = await import('../../../apps/desktop/src/session/renderer/lib/stores/view-state-cache')
  return { ...workspace, viewStateCache, saves: () => calls.filter(([channel]) => channel === 'viewState.save'), reads: () => calls.filter(([channel]) => channel === 'viewState.getAll').length, asked: () => calls.filter(([channel]) => channel === 'viewState.getAll'),
    link: (state: string) => { linkState = state; for (const listener of [...links]) listener(state) }, setHome: (next: unknown) => { home = next; homeChanged(next) } }
}

beforeEach(() => { vi.unstubAllGlobals(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true) })

it('a write before the entries are read is not stored; one after keeps the rest of its node', async () => {
  const { writeWorkspace, readWorkspace, viewStateCache, saves } = await desktop(async () => ui)
  writeWorkspace('ui', 'left', 250)
  expect(saves(), 'nothing written over what was not read').toEqual([])
  await viewStateCache.load('acc')
  expect(readWorkspace('ui', 'left')).toBe(300)
  writeWorkspace('ui', 'left', 250)
  expect(saves()).toEqual([['viewState.save', 'workspace:acc/ui', { left: 250, inner: 290 }]])
})

it('another account shown: its own entries are read, its followers told once they are here', async () => {
  const stored: Record<string, unknown>[] = [ui, { 'workspace:other/ui': { left: 400 } }]
  const { readWorkspace, viewStateCache, saves } = await desktop(async () => stored.shift())
  const told: unknown[] = []
  viewStateCache.onAccount((account) => told.push([account, readWorkspace('ui', 'left')]))
  await viewStateCache.load('acc')
  const { publishRendererSession } = await import('../../../apps/desktop/src/lib/sessionPublication')
  publishRendererSession('SIGNED_IN', { user: { id: 'other' } } as never)
  expect(told, 'not told before they are read').toEqual([['acc', 300]])
  expect(viewStateCache.holds('other')).toBe(false)
  const { writeWorkspace } = await import('../../../apps/desktop/src/lib/workspace/workspace')
  writeWorkspace('ui', 'left', 1)
  expect(saves(), 'nothing written over the new account\'s entries').toEqual([])
  await viewStateCache.load('other')
  expect(told).toEqual([['acc', 300], ['other', 400]])
})

it('old localStorage values wait for the entries, and none is lost to a start that never read them', async () => {
  const { viewStateCache, saves } = await desktop(async () => ({}))
  localStorage.setItem('old:width', '333')
  const { takeLegacyInterface } = await import('../../../apps/desktop/src/lib/viewStateTable')
  takeLegacyInterface('old:width', 'width', Number)
  expect(localStorage.getItem('old:width')).toBe('333')
  await viewStateCache.load('acc')
  expect(saves()).toEqual([['viewState.save', 'workspace:acc/ui', { width: 333 }]])
  expect(localStorage.getItem('old:width')).toBeNull()
})

it('stores that load before the entries take them once they are here, and write back what was stored', async () => {
  const placement = { source: { kind: 'chat', chatId: 'c1' }, target: { kind: 'chat', chatId: 'c2' } }
  const { viewStateCache, saves } = await desktop(async () => ({
    'workspace:acc/placement': { participants: { rightWidth: 620, placements: { c1: placement } } },
    'workspace:acc/modules': { 'gugu.settings.device': 'machine-2' },
  }))
  const { groupParticipantPanes } = await import('../../../apps/desktop/src/session/renderer/features/chats/group-participant-panes')
  const { settingsDeviceStore } = await import('../../../apps/desktop/src/session/renderer/features/remote-hosts/device-scope-store')
  expect([groupParticipantPanes.rightWidth, settingsDeviceStore.selected]).toEqual([480, 'local'])
  await viewStateCache.load('acc')
  expect([groupParticipantPanes.rightWidth, settingsDeviceStore.selected]).toEqual([620, 'machine-2'])
  groupParticipantPanes.rememberWidth(640)
  expect(saves().at(-1)).toEqual(['viewState.save', 'workspace:acc/placement', { participants: { rightWidth: 640, placements: { c1: placement } } }])
})

it('old localStorage values are in the workspace before the stores that read it are told', async () => {
  const placement = { source: { kind: 'chat', chatId: 'c1' }, target: { kind: 'chat', chatId: 'c2' } }
  const { viewStateCache, readWorkspace } = await desktop(async () => ({}))
  localStorage.setItem('gugu.group-participant-pane.v1:acc', JSON.stringify({ rightWidth: 620, placements: { c1: placement } }))
  const { groupParticipantPanes } = await import('../../../apps/desktop/src/session/renderer/features/chats/group-participant-panes')
  await viewStateCache.load('acc')
  expect(groupParticipantPanes.rightWidth).toBe(620)
  groupParticipantPanes.rememberWidth(640)
  expect(readWorkspace('placement', 'participants')).toEqual({ rightWidth: 640, placements: { c1: placement } })
})

it('a read that decides what is drawn asks again after a dropped link, and passes on a refusal', async () => {
  const started = await desktop(async () => ui)
  const { askLocalHost } = await import('../../../apps/desktop/src/lib/session/viewStateReading')
  // An opening that failed says so in its own words, with no code; a dropped link has one.
  const answers = [() => Promise.reject(new Error('Cannot reach the task host')), () => Promise.reject(unreachable()), () => Promise.resolve('saved')]
  const read = askLocalHost(() => answers.shift()!())
  await new Promise((resolve) => setTimeout(resolve))
  expect(answers).toHaveLength(2)
  started.link('open')
  await expect(read).resolves.toBe('saved')
  await expect(askLocalHost(() => Promise.reject(new Error('database')))).rejects.toThrow('database')
})

async function gate(started: Awaited<ReturnType<typeof desktop>>) {
  const { ViewStateGate } = await import('../../../apps/desktop/src/components/ViewStateGate')
  const { act } = await import('react')
  const box = document.createElement('div')
  const root = createRoot(box)
  await act(async () => { root.render(<ViewStateGate account="acc"><p>the product {String(started.readWorkspace('ui', 'left'))}</p></ViewStateGate>) })
  return { box, act, unmount: () => act(() => root.unmount()) }
}
it('the account is drawn only once its entries are here, however long the process takes', async () => {
  let answer!: (entries: unknown) => void
  const started = await desktop(() => new Promise((resolve) => { answer = resolve }))
  const { box, act, unmount } = await gate(started)
  expect(box.querySelector('[data-testid=full-screen-loader]')).not.toBeNull()
  await act(async () => { started.link('open') })
  expect(started.reads(), 'the request that waits is not asked twice').toBe(1)
  await act(async () => { answer(ui) })
  expect(box.textContent).toContain('the product')
  unmount()
})

it('an account whose data is being moved says so while it waits, and nothing once it is done', async () => {
  const started = await desktop(() => new Promise(() => {}))
  const { box, act, unmount } = await gate(started)
  expect(box.querySelector('p[role=status]')).toBeNull()
  await act(async () => { started.setHome({ accountId: 'acc', deviceId: null, down: false, moving: true }) })
  expect(box.querySelector('p[role=status]')?.textContent).toBeTruthy()
  await act(async () => { started.setHome({ accountId: 'acc', deviceId: null, down: false }) })
  expect(box.querySelector('p[role=status]')).toBeNull()
  unmount()
})

it('a link that dropped keeps loading and asks again when it is back', async () => {
  const answers = [() => Promise.reject(unreachable()), () => Promise.resolve(ui)]
  const started = await desktop(() => answers.shift()!())
  const { box, act, unmount } = await gate(started)
  expect(box.querySelector('[data-testid=full-screen-loader]')).not.toBeNull()
  await act(async () => { started.link('open') })
  expect(box.textContent).toContain('the product')
  unmount()
})

it('a process that will not serve shows the failure, never the page; one that serves after all is read', async () => {
  const answers = [() => Promise.reject(unreachable()), () => Promise.resolve(ui)]
  const started = await desktop(() => answers.shift()!())
  const { accountProcessHome } = await import('../../../apps/desktop/src/lib/devices/accountProcessHome')
  accountProcessHome.home()
  started.setHome({ accountId: 'acc', deviceId: null, down: true })
  const { box, act, unmount } = await gate(started)
  expect(box.querySelector('[data-testid=view-state-failed]')).not.toBeNull()
  expect(box.textContent).not.toContain('the product')
  await act(async () => { started.setHome({ accountId: 'acc', deviceId: 'd', down: false }); started.link('open') })
  expect(box.textContent).toContain('the product')
  unmount()
})

it('a database that could not be read shows the failure, and Try again reads again', async () => {
  const answers = [() => Promise.reject(new Error('database disk image is malformed')), () => Promise.resolve(ui)]
  const started = await desktop(() => answers.shift()!())
  started.link('open')
  const { box, act, unmount } = await gate(started)
  expect(box.querySelector('[data-testid=view-state-failed]')).not.toBeNull()
  await act(async () => { box.querySelector('button')!.click() })
  expect(box.textContent).toContain('the product')
  unmount()
})

it('while the host has another account\'s data open the page waits, then says it did not change; Try again and Sign out work', async () => {
  const answers: unknown[] = [null, null, ui]
  const started = await desktop(async () => answers.shift())
  started.link('open')
  const { ACCOUNT_SWITCH_LIMIT_MS } = await import('../../../apps/desktop/shared/account-switch')
  expect(ACCOUNT_SWITCH_LIMIT_MS, 'terminals 5 s, then the exit 12 s').toBe(17_000)
  vi.useFakeTimers()
  try {
    const { box, act, unmount } = await gate(started)
    const shows = (id: string) => box.querySelector(`[data-testid=${id}]`) !== null
    const [retry, signOut] = [0, 1].map((at) => () => act(async () => { box.querySelectorAll('button')[at].click() }))
    expect(shows('account-switching')).toBe(true)
    expect(box.textContent).not.toContain('the product')
    await act(async () => { vi.advanceTimersByTime(ACCOUNT_SWITCH_LIMIT_MS - 1) })
    expect(shows('account-switching'), 'the usual waits are not a failure').toBe(true)
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(shows('account-not-switched')).toBe(true)
    await signOut()
    expect(logout).toHaveBeenCalledTimes(1)
    await retry()
    expect([shows('account-switching'), started.reads()]).toEqual([true, 2])
    await act(async () => { vi.advanceTimersByTime(ACCOUNT_SWITCH_LIMIT_MS) })
    await retry()
    expect(box.textContent).toContain('the product')
    unmount()
  } finally { vi.useRealTimers() }
})

it('the host is asked for the account shown', async () => {
  const started = await desktop(async () => ui)
  await started.viewStateCache.load('acc')
  expect(started.asked()).toEqual([['viewState.getAll', 'acc']])
})

it('a page with no session host of its own (web, phone) draws at once and asks nobody', async () => {
  const started = await desktop(async () => null)
  vi.stubGlobal('guguFirstFrame', undefined)
  delete (window as { guguFirstFrame?: unknown }).guguFirstFrame
  vi.resetModules()
  const { ViewStateGate } = await import('../../../apps/desktop/src/components/ViewStateGate')
  const { act } = await import('react')
  const box = document.createElement('div')
  const root = createRoot(box)
  await act(async () => { root.render(<ViewStateGate account="acc"><p>the product</p></ViewStateGate>) })
  expect(box.textContent).toBe('the product')
  expect(started.reads()).toBe(0)
  await act(async () => root.unmount())
})
