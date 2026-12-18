// @vitest-environment jsdom
// The workspace document (lib/workspace): the one place layout is kept. Layout stored before it moves in once, into the
// account it belongs to; nothing of it is evicted by size or count; a node goes when what it describes goes.
import { beforeEach, expect, it, vi } from 'vitest'

const stored = (key: string, value: unknown, at = 1) => localStorage.setItem(`gugu.view-state:${key}`, JSON.stringify({ at, value }))
const storedKeys = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((key) => key.startsWith('gugu.view-state:')).map((key) => key.slice('gugu.view-state:'.length)).sort()

async function start(values: Record<string, unknown>, account: string | null = 'acc') {
  localStorage.clear()
  if (account) localStorage.setItem('gugu.readModel.v1.account', account)
  let at = 1
  for (const [key, value] of Object.entries(values)) stored(key, value, at++)
  vi.resetModules()
  const workspace = await import('../../../apps/desktop/src/lib/workspace/workspace')
  const { viewStateCache } = await import('../../../apps/desktop/src/session/renderer/lib/stores/view-state-cache')
  return { ...workspace, viewStateCache }
}

beforeEach(() => { localStorage.clear() })

it('the layout stored before the workspace moves in, each entry to its place and account, and its old key goes', async () => {
  const screen = { blocks: { b1: { kind: 'chat', chatId: 'c1' } }, layout: { block: 'b1' } }
  const { readWorkspace } = await start({
    navigation: { currentViewId: 'home' },
    sidebar: { sidebarFolds: { topics: true } },
    'session:s1': { diffView: {} },
    'session:s1:tabs': { groups: [] },
    'chat:c1:tabs': { groups: [{ groupId: 'g' }] },
    'chat:project:p1:tabs': { groups: [] },
    'view:acc//screen': { snapshot: screen },
    'view:other//screen': { snapshot: { blocks: {} } },
    'view:acc//app-placement': { placements: {} },
    'view:acc//participant-panes': { rightWidth: 500, placements: {} },
    'view:acc/c1/reading:chat:c1': { position: { atBottom: true } },
    'view:acc/c1/members': { query: 'Sim' },
    'view:@device//ui:gugu.taskpage.sidebarWidth': { value: 300 },
    // Not layout: these stay where they are.
    'view:acc/c1/draft': { text: 'hi' },
    'view:acc//tab-placement': { placements: {} },
    'view:acc//ui:last-live-effort': { value: { s1: 'high' } },
  })
  expect(readWorkspace('shell', 'navigation')).toEqual({ currentViewId: 'home' })
  expect(readWorkspace('shell', 'sidebar')).toEqual({ sidebarFolds: { topics: true } })
  expect(readWorkspace(['sessions', 's1'], 'view')).toEqual({ diffView: {} })
  expect(readWorkspace(['sessions', 's1'], 'tabs')).toEqual({ groups: [] })
  expect(readWorkspace(['chats', 'c1'], 'tabs')).toEqual({ groups: [{ groupId: 'g' }] })
  expect(readWorkspace(['chats', 'project:p1'], 'tabs')).toEqual({ groups: [] })
  expect(readWorkspace('shell', 'screen')).toEqual(screen)
  expect(readWorkspace('shell', 'screen', 'other'), 'another account keeps its own').toEqual({ blocks: {} })
  expect(readWorkspace('placement', 'participants')).toEqual({ rightWidth: 500, placements: {} })
  expect(readWorkspace(['chats', 'c1'], 'reading:chat:c1')).toEqual({ position: { atBottom: true } })
  expect(readWorkspace(['chats', 'c1'], 'members')).toEqual({ query: 'Sim' })
  expect(readWorkspace('ui', 'gugu.taskpage.sidebarWidth')).toBe(300)
  expect(storedKeys().filter((key) => !key.startsWith('workspace:'))).toEqual([
    'view:acc//tab-placement', 'view:acc//ui:last-live-effort', 'view:acc/c1/draft',
  ])
})

it('an old entry with no place stays as it was, said with its key and reason', async () => {
  const { readWorkspace } = await start({ 'view:acc/c1/ui:odd': { value: 1 }, 'view:acc//screen': {} })
  expect(readWorkspace('shell', 'screen')).toBeUndefined()
  expect(storedKeys()).toEqual(['view:acc//screen', 'view:acc/c1/ui:odd'])
})

it('with no account known, the old layout waits, untouched, for the first account', async () => {
  const { readWorkspace } = await start({ 'chat:c1:tabs': { groups: [] } }, null)
  expect(storedKeys()).toEqual(['chat:c1:tabs'])
  const { publishRendererSession } = await import('../../../apps/desktop/src/lib/sessionPublication')
  publishRendererSession('SIGNED_IN', { user: { id: 'first' } } as never)
  expect(readWorkspace(['chats', 'c1'], 'tabs')).toEqual({ groups: [] })
  expect(storedKeys()).toEqual(['workspace:first/chats/c1'])
})

it('nothing of the layout is evicted: 300 chats each keep their side panel', async () => {
  const { readWorkspace, writeWorkspace } = await start({})
  const tabs = (i: number) => ({ groups: [{ groupId: `g${i}`, tabManager: { tabs: [{ kind: 'chat-panel', tabId: `t${i}`, path: '/a/rather/long/path/to/a/folder' }] } }] })
  for (let i = 0; i < 300; i++) writeWorkspace(['chats', `c${i}`], 'tabs', tabs(i))
  for (let i = 0; i < 300; i++) expect(readWorkspace(['chats', `c${i}`], 'tabs')).toEqual(tabs(i))
  expect(storedKeys().filter((key) => key.startsWith('workspace:acc/chats/'))).toHaveLength(300)
})

it('a chat that goes takes its node, and a late write from a view on its way out does not bring it back', async () => {
  const { readWorkspace, writeWorkspace, forgetWorkspace, workspaceNodeBack } = await start({})
  writeWorkspace(['chats', 'c1'], 'tabs', { groups: [] })
  writeWorkspace(['chats', 'c1'], 'members', { query: 'a' })
  forgetWorkspace(['chats', 'c1'])
  writeWorkspace(['chats', 'c1'], 'members', { query: 'late' })
  expect(readWorkspace(['chats', 'c1'], 'members')).toBeUndefined()
  expect(storedKeys()).toEqual([])
  workspaceNodeBack(['chats', 'c1'])
  writeWorkspace(['chats', 'c1'], 'members', { query: 'again' })
  expect(readWorkspace(['chats', 'c1'], 'members')).toEqual({ query: 'again' })
})

it('a layout key from before the workspace is refused: there is no second way to store layout', async () => {
  const { viewStateCache } = await start({})
  expect(() => viewStateCache.write('chat:c1:tabs', { groups: [] })).toThrow(/belongs to no model/)
  expect(() => viewStateCache.write('view:acc//screen', { snapshot: {} })).toThrow(/belongs to no model/)
})

it('a full page storage is said with what fills it, and nothing is evicted to make room', async () => {
  const { writeWorkspace, readWorkspace } = await start({})
  writeWorkspace(['chats', 'kept'], 'tabs', { groups: [] })
  const { log } = await import('../../../apps/desktop/src/session/renderer/utils/logger')
  const said = vi.spyOn(log, 'error')
  const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }) })
  writeWorkspace(['chats', 'c2'], 'tabs', { groups: [] })
  setItem.mockRestore()
  expect(said).toHaveBeenCalledWith('local storage is full: view state not stored', expect.objectContaining({ key: 'workspace:acc/chats/c2', largest: expect.any(Array) }))
  expect(readWorkspace(['chats', 'kept'], 'tabs')).toEqual({ groups: [] })
  expect(storedKeys()).toContain('workspace:acc/chats/kept')
})

it('the windows standing apart follow the account: another account signing in closes the last one\'s, unwritten, and opens its own', async () => {
  const mine = { kind: 'session', projectId: 'p1', sessionId: 's1' }
  const theirs = { kind: 'chat', chatId: 'c9' }
  await start({ 'workspace:acc/shell': { windows: [mine] }, 'workspace:other/shell': { windows: [theirs] } })
  // The app's store first: it binds the singleton the screen layout reads (app-state-ref).
  await import('../../../apps/desktop/src/session/renderer/lib/stores/app-state')
  const { ensureScreenLayoutSync } = await import('../../../apps/desktop/src/session/renderer/app/screen-layout-actions')
  const { auxWindows } = await import('../../../apps/desktop/src/session/renderer/app/aux-windows')
  const { readWorkspace } = await import('../../../apps/desktop/src/lib/workspace/workspace')
  const open = () => [...auxWindows.windows.values()].map(({ content }) => content)
  ensureScreenLayoutSync()
  expect(open()).toEqual([mine])
  const { publishRendererSession } = await import('../../../apps/desktop/src/lib/sessionPublication')
  publishRendererSession('SIGNED_IN', { user: { id: 'other' } } as never)
  expect(open()).toEqual([theirs])
  await new Promise((resolve) => setTimeout(resolve, 1100))
  expect(readWorkspace('shell', 'windows', 'other'), 'the new account keeps its own windows').toEqual([theirs])
  expect(readWorkspace('shell', 'windows', 'acc'), 'the last account\'s windows are not written away').toEqual([mine])
})

it('moving the old layout a second time changes nothing: what moved stays, nothing is moved twice', async () => {
  await start({ 'chat:c1:tabs': { groups: [] }, 'view:acc//screen': { snapshot: { blocks: {} } }, 'view:acc/c1/ui:odd': { value: 1 } })
  const once = storedKeys().map((key) => [key, localStorage.getItem(`gugu.view-state:${key}`)])
  vi.resetModules()
  const { readWorkspace } = await import('../../../apps/desktop/src/lib/workspace/workspace')
  expect(storedKeys().map((key) => [key, localStorage.getItem(`gugu.view-state:${key}`)])).toEqual(once)
  expect(readWorkspace(['chats', 'c1'], 'tabs')).toEqual({ groups: [] })
})

it('an old entry that cannot move is said again at the next start, with its key and reason', async () => {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  const stuck = () => said.mock.calls.filter(([message, fields]) => String(message).includes('could not move into the workspace')
    && (fields as { key?: string } | undefined)?.key === 'view:acc/c1/ui:odd')
  await start({ 'view:acc/c1/ui:odd': { value: 1 } })
  expect(stuck()).toHaveLength(1)
  vi.resetModules()
  await import('../../../apps/desktop/src/lib/workspace/workspace')
  expect(stuck()).toHaveLength(2)
  expect(storedKeys()).toEqual(['view:acc/c1/ui:odd'])
  said.mockRestore()
})

it('a chat\'s details pages: a new open of the tab starts on the details, the same open after a restart keeps the page walked into', async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  type Stack = { page: string; push: (page: 'main' | 'members') => void; pop: () => void }
  let act!: typeof import('react').act
  /** The topic details as TopicDetailsMain holds them: opened on 'main', 'members' walked into. Modules as loaded now. */
  async function show(opening: number) {
    const React = await import('react')
    act = React.act
    const { createRoot } = await import('react-dom/client')
    const { useDetailsPages } = await import('../../../apps/desktop/src/components/chat/useSettingsPages')
    let stack!: Stack
    const Probe = () => { stack = useDetailsPages<'main' | 'members'>('t1', opening, ['main']); return null }
    const root = createRoot(document.createElement('div'))
    await act(async () => { root.render(React.createElement(Probe)) })
    return { stack: () => stack, unmount: () => act(() => root.unmount()) }
  }
  await start({})
  const first = await show(1)
  expect(first.stack().page).toBe('main')
  await act(async () => { first.stack().push('members') })
  expect(first.stack().page).toBe('members')
  first.unmount()
  const reopened = await show(2)
  expect(reopened.stack().page, 'closed and opened again: the details').toBe('main')
  await act(async () => { reopened.stack().push('members') })
  reopened.unmount()
  vi.resetModules()
  const restarted = await show(2)
  expect(restarted.stack().page, 'the same open after a restart: the page it was left on').toBe('members')
  await act(async () => { restarted.stack().pop() })
  expect(restarted.stack().page).toBe('main')
  restarted.unmount()
})
