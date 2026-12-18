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
