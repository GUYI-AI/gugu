// @vitest-environment jsdom
import { QueryClientProvider, focusManager, onlineManager } from '@tanstack/react-query'
import type { Session as RendererSession } from '@supabase/supabase-js'
import { publishRendererSession } from '@/lib/sessionPublication'
import { queryClient as replicaClient } from '@/lib/replica'
import React, { act } from 'react'
import { runInAction } from 'mobx'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { conversationLink } from '@gugu/core/shared/ui/guguLink'
import { messageQuoteLink } from '@gugu/core/shared/ui/messageQuote'
import { publishChatSummaries, publishContactSummaries } from '@/lib/chatSummariesBridge'
import { UI_EVENTS } from '@/lib/uiEvents'
import { takeTaskReveal } from '@/hooks/useSourceMessageReveal'
import { takeFlashWords } from '@/lib/sourceMessageReveal'
import type { TaskTurnHit } from '@shared/core/search'
import { GlobalSearch } from './global-search'
import { messageKinds } from './use-global-search'
import { resetSearchSession, updateSearchSession, useSearchSession, type SearchSession } from './search-session'
import { installIdentityDirectoryBridge, publishIdentityDirectory } from '@/lib/identityDirectoryBridge'
import { publishSelfIdentity } from '@/lib/selfIdentityBridge'
import { faceImageUrl, identityFace } from '@/lib/identityFace'
import { displayIdentity } from '../../../../../../../tests/support/testHarness'
import { sessionAgentBindings } from '../sessions/stores/session-agent-bindings'
import { installPhoneImeDismiss } from '@/mobile/usePhoneImeDismiss'
import { viewStateCache } from '@renderer/lib/stores/view-state-cache'
import { rankMentionCandidates } from '@/lib/mentionRanking'

const remote = vi.hoisted(() => ({ opened: [] as unknown[], turns: vi.fn(), indexStatus: vi.fn(), messages: vi.fn(), signals: [] as AbortSignal[], firstOfDay: vi.fn(), viewFilters: [] as unknown[][], local: vi.fn(), desktop: false }))
vi.mock('@/lib/guguLinks', () => ({ followLink: (target: unknown) => { remote.opened.push(target); return true } }))
// The group roster replica's answer (ids only, as the server sends it): fixed here. The names come from the identity
// directory the panel reads, and the order from the @ ranking, both for real.
const roster = vi.hoisted(() => ({ humans: [] as { id: string; type: 'human' }[], agents: [] as { id: string; type: 'agent' }[] }))
vi.mock('@/hooks/useRoomCollab', async (original) => ({
  ...await original<typeof import('@/hooks/useRoomCollab')>(),
  useRoomCollab: (chatId: string | null) => ({ snapshot: chatId ? roster : null, error: null, reload: async () => {}, authorityRevision: 0 }),
}))
vi.mock('@renderer/lib/ipc', async (original) => ({
  ...await original<typeof import('@renderer/lib/ipc')>(),
  rpc: { search: { taskTurns: remote.turns, taskTurnIndexStatus: remote.indexStatus } },
}))
vi.mock('@/lib/supabase', () => ({ chatDb: { rpc: (...args: unknown[]) => ({ abortSignal: (signal: AbortSignal) => { remote.signals.push(signal); return remote.messages(...args) } }), from: (table: string) => {
  // The one REST read: messages_view, filtered and ordered, first row (firstMessageOn). Records the filters it was given.
  const chain: Record<string, (...args: unknown[]) => unknown> = {}
  for (const name of ['select', 'eq', 'neq', 'is', 'gte', 'order']) chain[name] = (...args: unknown[]) => { remote.viewFilters.push([table, name, ...args]); return chain }
  chain.limit = async () => remote.firstOfDay()
  return chain
} } }))
vi.mock('@/platform/desktopIpc', () => ({ desktopIpc: () => remote.desktop
  ? { invoke: remote.local, eventOn: () => () => {} } : null }))
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string, params?: object) => params ? `${key} ${JSON.stringify(params)}` : key }) }))

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
Element.prototype.scrollIntoView ??= () => {}

const GROUP = '0b1e7c1a-0000-4000-8000-000000000001'
const OTHER = '0b1e7c1a-0000-4000-8000-000000000002'
const NEW = '0b1e7c1a-0000-4000-8000-0000000000aa'
const OLD = '0b1e7c1a-0000-4000-8000-0000000000bb'
const turn: TaskTurnHit = { sessionId: 's1', projectId: 'p1', title: '发布排查', archived: false, itemId: 's1:turn:s3:m', role: 'assistant', excerpt: '已经把回滚开关打开了', at: '2026-10-31 08:00:00' }
const rows = [
  { id: NEW, chat_id: GROUP, sender_user_id: 'u1', sender_name: '阿威', content_type: 'text', content: '收到，回滚脚本已经演练过', created_at: '2026-10-31T09:00:00Z', file_item_id: null },
  { id: OLD, chat_id: OTHER, sender_user_id: 'u2', sender_name: '小林', content_type: 'attachment', content: '回滚方案.pdf', created_at: '2026-10-30T09:00:00Z', file_item_id: 'f1' },
]
const systemRow = { ...rows[0]!, id: 'system-row', sender_user_id: null, sender_name: '未知用户', content_type: 'system', content: 'Codex 1 加入了群聊' }

let host: HTMLDivElement
let root: Root
let closed = 0
function setNetwork(online: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online })
  window.dispatchEvent(new Event(online ? 'online' : 'offline'))
  onlineManager.setOnline(online)
}
// Synthetic identity only: no token, network, real account or profile.
const signIn = (id: string) => publishRendererSession('SIGNED_IN', { user: { id } } as RendererSession)
const ensureIdentity = vi.fn()
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // Debounce, query notifications and indexing polls keep their real intervals on a virtual clock.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  remote.opened = []
  remote.desktop = false
  remote.local.mockReset().mockResolvedValue([])
  closed = 0
  remote.turns.mockReset().mockResolvedValue([turn])
  remote.indexStatus.mockReset().mockResolvedValue({ state: 'ready' })
  focusManager.setFocused(true)
  onlineManager.setOnline(true)
  remote.messages.mockReset().mockResolvedValue({ data: rows, error: null })
  remote.firstOfDay.mockReset(); remote.viewFilters = []
  publishSelfIdentity({ userId: 'me-1', displayName: null, guguNumber: null })
  signIn('me-1')
  localStorage.clear(); viewStateCache.forget('view:')
  installIdentityDirectoryBridge()
  publishIdentityDirectory({}, ensureIdentity.mockReset())
  runInAction(() => sessionAgentBindings.bindings.clear())
  publishChatSummaries([
    { id: GROUP, kind: 'group', unread_count: 0, name: '搜索测试群甲', last_message_at: '2026-10-31T00:00:00Z' },
    { id: OTHER, kind: 'group', unread_count: 0, name: '设计组', last_message_at: '2026-10-31T00:00:00Z' },
  ])
  resetSearchSession()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  try {
    focusManager.setFocused(undefined)
    await act(async () => root.unmount())
    publishRendererSession('SIGNED_OUT', null)
    replicaClient.removeQueries({ queryKey: ['taskTurnSearch'] })
    setNetwork(true)
    publishSelfIdentity(null)
    host.remove()
    publishIdentityDirectory(null, null)
    runInAction(() => sessionAgentBindings.bindings.clear())
  } finally {
    vi.clearAllTimers()
    vi.useRealTimers()
  }
})

// The typed words are asked at once (no debounce); the two queries answer on the next turns.
const settle = async () => { for (let round = 0; round < 3; round++) await act(async () => { await vi.advanceTimersByTimeAsync(120) }) }
async function render(text: string, tasks = true) {
  await act(async () => root.render(<QueryClientProvider client={replicaClient}><GlobalSearch tasks={tasks} onClose={() => {}} onOpen={() => { closed++ }} /><SessionProbe /></QueryClientProvider>))
  await act(async () => updateSearchSession({ text }))
  await settle()
}
// React reads a controlled-or-not input's change through the native value setter, as a real date pick does.
const setDate = (input: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}
let latestSession: SearchSession | null = null
function SessionProbe() { latestSession = useSearchSession(); return null }
const sessionSnapshot = () => latestSession
const options = () => [...host.querySelectorAll<HTMLElement>('[role=option]')]
const recentWords = () => [...host.querySelectorAll<HTMLElement>('[data-testid=global-search-recent] button:not([data-testid=global-search-recent-clear])')].map((button) => button.textContent)
const headers = () => [...host.querySelectorAll<HTMLElement>('[role=listbox] [data-search-scope]')].map((button) => button.textContent)


it('drops a freshly cached message search after personal deletion while retaining the other conversation', async () => {
  await render('回滚', false)
  expect(host.textContent).toContain(rows[0].content)
  const calls = remote.messages.mock.calls.length
  remote.messages.mockResolvedValue({ data: [rows[1]], error: null })
  await act(async () => publishChatSummaries([
    { id: GROUP, kind: 'group', name: '搜索测试群甲', unread_count: 0, conversation_cleared_at: '2026-11-14T00:00:00.000501Z' },
    { id: OTHER, kind: 'group', name: '设计组', unread_count: 0 },
  ]))
  await settle()
  expect(host.textContent).not.toContain(rows[0].content)
  expect(host.textContent).toContain('回滚方案.pdf')
  expect(remote.messages.mock.calls.length).toBeGreaterThan(calls)
})

it('does not reuse another account message search when both accounts have no clear boundary', async () => {
  await render('回滚', false)
  expect(host.textContent).toContain(rows[0].content)
  const calls = remote.messages.mock.calls.length
  remote.messages.mockResolvedValue({ data: [], error: null })
  await act(async () => { publishSelfIdentity({ userId: 'other-account', displayName: null, guguNumber: null }); signIn('other-account') })
  await settle()
  expect(host.textContent).not.toContain(rows[0].content)
  expect(remote.messages.mock.calls.length).toBeGreaterThan(calls)
})
const tab = (key: string) => [...host.querySelectorAll<HTMLElement>('[role=tab]')].find((button) => button.textContent!.startsWith(key))!

describe('global search sender avatars', () => {
  const photo = 'https://db.example/storage/v1/object/public/avatars/sender.png'

  it.each(['agent', 'human'] as const)('shows the %s sender photo through the real Avatar', async (type) => {
    publishIdentityDirectory({ u1: displayIdentity('u1', { type, display_name: 'Sender', avatar: photo }) }, ensureIdentity)
    await render('回滚')
    const image = options()[0]!.querySelector<HTMLImageElement>('img')
    expect(image?.src).toBe(photo)
    expect(image?.alt).toBe('Sender')
    expect(image?.style.width).toBe('20px')
    expect(image?.style.height).toBe('20px')
    expect(!!options()[0]!.querySelector('[data-agent]')).toBe(type === 'agent')
  })

  it('keeps the sender-id placeholder when the display name changes', async () => {
    publishIdentityDirectory({ u1: displayIdentity('u1', { avatar: null }) }, ensureIdentity)
    await render('回滚')
    expect(options()[0]!.querySelector('img')?.getAttribute('src')).toBe(faceImageUrl(identityFace({ id: 'u1', avatar: null, type: 'human' }), 'test'))
    await act(async () => publishIdentityDirectory({ u1: displayIdentity('u1', { display_name: 'Renamed', avatar: null }) }, ensureIdentity))
    expect(options()[0]!.querySelector('img')?.getAttribute('src')).toBe(faceImageUrl(identityFace({ id: 'u1', avatar: null, type: 'human' }), 'test'))
  })

  it('replaces a missing identity placeholder without querying again or changing the selected result', async () => {
    await render('回滚')
    const input = host.querySelector<HTMLInputElement>('[data-testid=global-search-input]')!
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    const selected = options().find((option) => option.getAttribute('aria-selected') === 'true')
    expect(ensureIdentity).toHaveBeenCalledWith(['u1'])
    expect(options()[0]!.querySelector('img')?.getAttribute('src')).toBe(faceImageUrl(identityFace({ id: 'u1', avatar: null, type: 'human' }), 'test'))
    const messageCalls = remote.messages.mock.calls.length
    const taskCalls = remote.turns.mock.calls.length
    await act(async () => publishIdentityDirectory({ u1: displayIdentity('u1', { avatar: photo }) }, ensureIdentity))
    expect(options()[0]!.querySelector('img')?.getAttribute('src')).toBe(photo)
    expect(options().find((option) => option.getAttribute('aria-selected') === 'true')).toBe(selected)
    expect(remote.messages).toHaveBeenCalledTimes(messageCalls)
    expect(remote.turns).toHaveBeenCalledTimes(taskCalls)
  })

  it('keeps the file icon even when the sender has a photo', async () => {
    publishIdentityDirectory({ u2: displayIdentity('u2', { avatar: photo }) }, ensureIdentity)
    await render('回滚')
    const fileAvatar = options()[2]!.firstElementChild!
    expect(fileAvatar.querySelector('img')).toBeNull()
    expect(fileAvatar.querySelector('svg')).not.toBeNull()
  })

  it('follows the existing task-agent binding and keeps an unbound turn unchanged', async () => {
    publishIdentityDirectory({ agent: displayIdentity('agent', { type: 'agent', avatar: photo }) }, ensureIdentity)
    await render('回滚')
    expect(options()[1]!.firstElementChild?.textContent).toBe('g')
    await act(async () => sessionAgentBindings.note('s1', 'agent'))
    expect(options()[1]!.querySelector('img')?.getAttribute('src')).toBe(photo)
  })

  it('keeps the user side of a task unchanged even when that task has an agent binding', async () => {
    sessionAgentBindings.note('s1', 'agent')
    publishIdentityDirectory({ agent: displayIdentity('agent', { type: 'agent', avatar: photo }) }, ensureIdentity)
    remote.turns.mockResolvedValue([{ ...turn, role: 'user' }])
    await render('回滚')
    expect(options()[1]!.firstElementChild?.textContent).toBe('g')
    expect(options()[1]!.querySelector('img')).toBeNull()
  })
})

describe('global search panel', () => {
  it('shows only a group reply destination when a search hit was sent to the owner in a group', async () => {
    remote.turns.mockResolvedValue([{ ...turn, excerpt: 'private owner group reply', activity: { kind: 'sent', id: 'send', addresses: {
      target: { kind: 'chat', conversationId: GROUP, whisper: false, threadRootId: null }, recipients: ['user:me-1'], confirmed: true, chatKind: 'group', replyTo: null,
    } } }])
    await render('private')
    expect(host.innerHTML).not.toContain('private owner group reply')
    expect(host.textContent).not.toContain('private owner group reply')
    expect(options()[1]!.textContent).toContain('搜索测试群甲')
  })

  it('keeps an activity search hit without rendering its body in text, title or accessible labels', async () => {
    const { readDeliveryEnvelope } = await import('@gugu/core/local/agent/deliveryEnvelope')
    const facts = readDeliveryEnvelope('<gugu_delivery route="chat" from="Worker" from_id="user:worker" from_type="agent"><![CDATA[private folded body]]></gugu_delivery>')!.segments.map(part => part.facts)
    remote.turns.mockResolvedValue([{ ...turn, role: 'user', excerpt: 'private folded body', activity: { kind: 'received', id: 'input', facts } }])
    await render('private')
    expect(host.innerHTML).not.toContain('private folded body')
    expect(host.textContent).not.toContain('private folded body')
    expect(options()).toHaveLength(3)
    expect(options()[1]!.textContent).toContain('Worker')
    await act(async () => options()[1]!.click())
    expect(takeTaskReveal('s1')).toBe(messageQuoteLink({ kind: 'session', sessionId: 's1', itemId: turn.itemId }))
  })

  it('preserves system-row filtering and neutral sender identity for scoped SQLite results', async () => {
    remote.desktop = true
    setNetwork(false)
    remote.local.mockResolvedValue([
      systemRow,
      { ...systemRow, id: 'senderless-text', content_type: 'text', content: 'orchid senderless text' },
      { ...rows[0]!, content: 'orchid ordinary message' },
    ])
    resetSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] })
    await render('orchid')
    expect(options()).toHaveLength(2)
    expect(options().map(option => option.textContent)).toEqual(expect.arrayContaining([
      expect.stringContaining('orchid senderless text'),
      expect.stringContaining('orchid ordinary message'),
    ]))
    expect(host.textContent).toContain('globalSearch.system')
    expect(host.textContent).not.toContain('未知用户')
    expect(host.textContent).not.toContain('Codex 1')
    expect(remote.messages).not.toHaveBeenCalledWith('message_search_as', expect.objectContaining({ p_chat_id: GROUP }))
  })

  for (const tasks of [true, false]) {
    const surface = tasks ? 'desktop' : 'phone chat-only entry'
    it(`excludes system rows from ${surface} search without losing ordinary messages (U-A)`, async () => {
      remote.turns.mockResolvedValue([])
      remote.messages.mockResolvedValue({ data: [systemRow, { ...rows[0]!, content: '收到加入了群聊的通知' }], error: null })
      await render('加入了群聊', tasks)
      expect(options()).toHaveLength(1)
      expect(options()[0]!.textContent).toContain('收到加入了群聊的通知')
      expect(host.textContent).not.toContain('Codex 1')
      expect(tab('globalSearch.facet.message').textContent).toBe('globalSearch.facet.message1')
    })

    it(`shows a neutral system identity for a senderless non-system hit in ${surface} search (U-B)`, async () => {
      // A cannot hide this case: a senderless text row must pass through the real mapping and rendering.
      remote.turns.mockResolvedValue([])
      remote.messages.mockResolvedValue({ data: [{ ...systemRow, content_type: 'text' }], error: null })
      await render('加入了群聊', tasks)
      expect(options()).toHaveLength(1)
      expect(options()[0]!.textContent).toContain('globalSearch.system')
      expect(host.textContent).not.toContain('未知用户')
      const avatar = options()[0]!.firstElementChild!
      expect(avatar.querySelector('svg')).not.toBeNull()
      expect(avatar.textContent).toBe('')
    })
  }

  it('keeps a real-user from chip filtering by sender id (U-from)', async () => {
    remote.messages.mockResolvedValue({ data: [systemRow, ...rows], error: null })
    await act(async () => updateSearchSession({ chips: [{ kind: 'from', userId: 'u1', name: '阿威' }] }))
    await render('回滚')
    expect(options()).toHaveLength(1)
    expect(options()[0]!.textContent).toContain('阿威')
    expect(options()[0]!.textContent).not.toContain('小林')
    expect(remote.turns).not.toHaveBeenCalled()
    expect(remote.messages).toHaveBeenCalledWith('message_search_as', { p_chat_id: null, p_query: '回滚', p_limit: 100 })
  })

  it('executes scoped local search while offline and renders its result without a cloud request', async () => {
    remote.desktop = true
    setNetwork(false)
    remote.local.mockResolvedValue([{ ...rows[0], content: 'orchid offline message', content_type: 'text', retracted_at: null }])
    resetSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] })
    await render('orchid', false)
    expect(remote.local).toHaveBeenCalledWith('imMessages.search', 'me-1', GROUP, 'orchid', 100, undefined)
    expect(options().map(option => option.textContent)).toEqual([expect.stringContaining('orchid offline message')])
    expect(remote.messages).not.toHaveBeenCalled()
    expect(remote.turns).not.toHaveBeenCalled()
  })

  it('holds the results while a search is on its way: no "nothing found", no 0 beside a filter', async () => {
    let answer!: (value: { data: typeof rows; error: null }) => void
    remote.messages.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    await render('回滚')
    expect(host.querySelector('[data-testid="global-search-pending"]')).not.toBeNull()
    expect(host.textContent).not.toContain('globalSearch.emptyFor')
    expect(host.querySelector('[role=tablist] [data-unknown]')).not.toBeNull()
    await act(async () => answer({ data: rows, error: null }))
    await settle()
    expect(host.querySelector('[data-testid="global-search-pending"]')).toBeNull()
    expect(options()).toHaveLength(3)
  })

  /**
   * Typing three characters, the results never go rows → none → rows and the list keeps its
   * height: while the next words' readings are on their way, the previous words' rows stay, dimmed.
   */
  it('typing keeps the previous words\' results (dimmed) until the next words\' land: never rows → none → rows', async () => {
    await render('回')
    expect(options().length).toBeGreaterThan(0)
    const counts: number[] = []
    const watch = new MutationObserver(() => { counts.push(options().length) })
    watch.observe(host, { subtree: true, childList: true, attributes: true })
    for (const words of ['回滚', '回滚开', '回滚开关']) {
      let answer!: (value: { data: typeof rows; error: null }) => void
      remote.messages.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
      await act(async () => updateSearchSession({ text: words }))
      await settle()
      expect(options().length).toBeGreaterThan(0)
      expect(host.querySelector('[role=listbox][data-stale]')).not.toBeNull()
      // Dimmed only by `.gg-stale` (after 150 ms, styles/staleResultsDelay.test.ts): nothing changes at once.
      expect(host.querySelector('[role=listbox][data-stale]')!.className).toContain('gg-stale')
      expect(host.querySelector('[role=listbox][data-stale]')!.className).not.toMatch(/opacity-/)
      expect(host.querySelector('[data-testid="global-search-pending"]')).toBeNull()
      await act(async () => answer({ data: rows, error: null }))
      await settle()
      expect(host.querySelector('[role=listbox][data-stale]')).toBeNull()
    }
    watch.disconnect()
    expect(counts.length).toBeGreaterThan(0)
    expect(counts.every((count) => count > 0)).toBe(true)
  })

  it('results left open past `fresh` stay as they are: ❌ dimmed, ❌ a found-nothing turned back into pending', async () => {
    await render('回滚')
    expect(options().length).toBeGreaterThan(0)
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(host.querySelector('[role=listbox][data-stale]')).toBeNull()
    remote.messages.mockResolvedValue({ data: [], error: null })
    remote.turns.mockResolvedValue([])
    await act(async () => updateSearchSession({ text: '没有的词' }))
    await settle()
    expect(host.textContent).toContain('globalSearch.emptyFor')
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(host.textContent).toContain('globalSearch.emptyFor')
    expect(host.querySelector('[data-testid="global-search-pending"]')).toBeNull()
  })

  it('a failed message search says so and lists what the tasks found, ❌ "nothing found"', async () => {
    remote.messages.mockResolvedValue({ data: null, error: { message: 'search is down' } })
    await render('回滚')
    expect(host.querySelector('[role=alert]')?.textContent).toContain('search is down')
    expect(host.querySelector('[data-testid="global-search-pending"]')).toBeNull()
    expect(options().map((option) => option.textContent)).toEqual([expect.stringContaining('已经把回滚开关打开了')])
  })

  it('keeps unscoped cloud search paused while offline', async () => {
    remote.desktop = true
    setNetwork(false)
    await render('orchid', false)
    expect(replicaClient.getQueryCache().find({ queryKey: ['messageSearch', 'me-1', 'orchid', null, '[]'] })?.state.fetchStatus).toBe('paused')
    expect(remote.messages).not.toHaveBeenCalled()
    expect(remote.local).not.toHaveBeenCalled()
    // Said, ❌ three placeholder rows for as long as the network is away.
    expect(host.querySelector('[role=alert]')?.textContent).toMatch(/offline|没有网络/i)
    expect(host.querySelector('[data-testid="global-search-pending"]')).toBeNull()
  })

  it('searches the stored messages of the signed-in account and changes ownership when the account changes', async () => {
    remote.desktop = true
    setNetwork(false)
    remote.local.mockImplementation(async (_method, account) => account === 'me-1'
      ? [{ ...rows[0], content: 'orchid only account A', content_type: 'text', retracted_at: null }] : [])
    resetSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] })
    await render('orchid')
    expect(options().map(option => option.textContent)).toEqual([expect.stringContaining('only account A')])
    await act(async () => { publishSelfIdentity({ userId: 'account-b', displayName: null, guguNumber: null }); signIn('account-b') })
    await settle()
    expect(remote.local).toHaveBeenLastCalledWith('imMessages.search', 'account-b', GROUP, 'orchid', 100, undefined)
    expect(options()).toHaveLength(0)
    expect(remote.messages).not.toHaveBeenCalledWith('message_search_as', expect.objectContaining({ p_chat_id: GROUP }))
  })

  it('without a signed-in account nothing is searched, and it says to sign in (❌ placeholders, ❌ no results)', async () => {
    remote.desktop = true
    setNetwork(false)
    publishSelfIdentity(null)
    publishRendererSession('SIGNED_OUT', null)
    resetSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] })
    await render('orchid')
    expect(host.querySelector('[role=alert]')?.textContent).toMatch(/Sign in to search|登录后/)
    expect(host.querySelector('[data-testid="global-search-pending"]')).toBeNull()
    expect(host.textContent).not.toContain('globalSearch.emptyFor')
    expect(remote.local).not.toHaveBeenCalled()
    expect(remote.messages).not.toHaveBeenCalledWith('message_search_as', expect.objectContaining({ p_chat_id: GROUP }))
  })

  it('offline, finds a message the open window never loaded through the local index in the in: scope', async () => {
    remote.desktop = true
    setNetwork(false)
    remote.local.mockResolvedValue([{ ...rows[0], id: 'unloaded-third', content: 'orchid third message', content_type: 'text', retracted_at: null }])
    resetSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] })
    await render('orchid')
    expect(options().map(option => option.textContent)).toEqual([expect.stringContaining('orchid third message')])
    expect(remote.local).toHaveBeenCalledWith('imMessages.search', 'me-1', GROUP, 'orchid', 100, undefined)
    expect(remote.messages).not.toHaveBeenCalled()
  })
  it('runs a word-less quick filter against the stored messages under in:', async () => {
    remote.desktop = true
    setNetwork(false)
    remote.local.mockResolvedValue([
      { ...rows[0]!, id: 'stored-link', content: 'see https://example.com', content_type: 'text', retracted_at: null },
      { ...rows[0]!, id: 'stored-plain', content: 'no link here', content_type: 'text', retracted_at: null },
    ])
    resetSearchSession({ chips: [{ kind: 'in', chatId: GROUP }, { kind: 'type', type: 'link' }] })
    await render('')
    expect(remote.local).toHaveBeenCalledWith('imMessages.search', 'me-1', GROUP, '', 100, undefined)
    expect(options().map(option => option.textContent)).toEqual([expect.stringContaining('example.com')])
    expect(remote.messages).not.toHaveBeenCalled()
  })
  it('online, searches one conversation in the cloud, so rows never stored on this device are found', async () => {
    remote.desktop = true
    remote.messages.mockResolvedValue({ data: [{ ...rows[0]!, id: 'never-stored', content: 'orchid only in the cloud' }], error: null })
    resetSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] })
    await render('orchid')
    expect(remote.messages).toHaveBeenCalledWith('message_search_as', { p_chat_id: GROUP, p_query: 'orchid', p_limit: 100 })
    expect(remote.local).not.toHaveBeenCalled()
    expect(options().map(option => option.textContent)).toEqual([expect.stringContaining('orchid only in the cloud')])
  })

  it('the phone IME dismisses after Enter still opens the selected message (#1385)', async () => {
    const remove = installPhoneImeDismiss(document)
    try {
      await render('回滚', false)
      const input = host.querySelector<HTMLInputElement>('[data-testid=global-search-input]')!
      input.focus()
      await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
      await act(async () => { await vi.advanceTimersByTimeAsync(5) })
      expect(remote.opened).toEqual([conversationLink(GROUP, NEW)])
      expect(closed).toBe(1)
      expect(document.activeElement).toBe(document.body)
    } finally { remove() }
  })
  it('searches local task content while indexing and refreshes the same query when ready', async () => {
    remote.indexStatus.mockResolvedValue({ state: 'preparing', done: 42, total: 100 })
    await render('回滚')
    expect(remote.turns).toHaveBeenCalledWith({ query: '回滚', limit: 100 })
    expect(host.querySelector('[role=status]')?.textContent).toBe('globalSearch.indexingTasksProgress {"percent":42}')
    expect(options()).toHaveLength(3)
    expect(host.textContent).not.toContain('globalSearch.emptyFor')
    remote.indexStatus.mockResolvedValue({ state: 'ready' })
    await act(async () => { await vi.advanceTimersByTimeAsync(2_200) })
    expect(remote.turns).toHaveBeenCalledWith({ query: '回滚', limit: 100 })
    expect(host.querySelector('[role=status]')).toBeNull()
    expect(options()).toHaveLength(3)
  })

  it('reports an indexing failure while still searching local task content', async () => {
    remote.indexStatus.mockResolvedValue({ state: 'failed' })
    await render('回滚')
    expect(options()).toHaveLength(3)
    expect(host.querySelector('[role=alert]')?.textContent).toBe('globalSearch.indexingTasksFailed')
    expect(host.textContent).not.toContain('globalSearch.emptyFor')
    expect(remote.turns).toHaveBeenCalledWith({ query: '回滚', limit: 100 })
  })
  it('lists chat messages and task content newest first, grouped by where they were said, the whole word highlighted', async () => {
    await render('回滚')
    expect(remote.messages).toHaveBeenCalledWith('message_search_as', { p_chat_id: null, p_query: '回滚', p_limit: 100 })
    expect(remote.turns).toHaveBeenCalledWith({ query: '回滚', limit: 100 })
    expect(headers()).toEqual(['搜索测试群甲', '发布排查 globalSearch.task', '设计组'])
    expect(options().map((option) => option.querySelector('mark')?.textContent)).toEqual(['回滚', '回滚', '回滚'])
    expect(tab('globalSearch.facet.all').textContent).toBe('globalSearch.facet.all3')
    expect(tab('globalSearch.facet.message').textContent).toBe('globalSearch.facet.message2')
    expect(tab('globalSearch.facet.file').textContent).toBe('globalSearch.facet.file1')
  })

  it('Tab moves through the filters; a filter shows only its hits', async () => {
    await render('回滚')
    const input = host.querySelector<HTMLInputElement>('[data-testid=global-search-input]')!
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })) })
    expect(tab('globalSearch.facet.message').getAttribute('aria-selected')).toBe('true')
    expect(options()).toHaveLength(2)
    await act(async () => tab('globalSearch.facet.task').click())
    expect(options().map((option) => option.textContent)).toEqual([expect.stringContaining('已经把回滚开关打开了')])
  })

  it('a group header narrows to that conversation, asking the cloud for that chat only and listing no task', async () => {
    await render('回滚')
    remote.turns.mockClear()
    await act(async () => [...host.querySelectorAll<HTMLElement>('[role=listbox] [data-search-scope]')][0]!.click())
    await settle()
    expect(remote.messages).toHaveBeenCalledWith('message_search_as', { p_chat_id: GROUP, p_query: '回滚', p_limit: 100 })
    // The same words' task answer is the one already read (it counts toward the line below the list): ❌ asked again.
    expect(remote.turns).not.toHaveBeenCalled()
    expect(options().map((option) => option.textContent)).not.toContainEqual(expect.stringContaining('已经把回滚开关打开了'))
  })

  it('typed in: resolves to a conversation by name; an unknown one finds nothing instead of searching everywhere', async () => {
    await render('in:设计 回滚')
    expect(remote.messages).toHaveBeenCalledWith('message_search_as', { p_chat_id: OTHER, p_query: '回滚', p_limit: 100 })
    remote.messages.mockClear()
    await act(async () => updateSearchSession({ text: 'in:不存在的群 回滚' }))
    await settle()
    expect(remote.messages).not.toHaveBeenCalled()
    expect(host.textContent).toContain('globalSearch.unresolved')
  })

  it('Enter opens the selected hit at its message; a task hit opens the task at the found item', async () => {
    await render('回滚')
    const input = host.querySelector<HTMLInputElement>('[data-testid=global-search-input]')!
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(closed).toBe(1)
    expect(remote.opened).toEqual([conversationLink(GROUP, NEW)])
    await act(async () => options()[1]!.click())
    expect(remote.opened[1]).toEqual({ kind: 'session', sessionId: 's1', projectId: 'p1' })
    expect(takeTaskReveal('s1')).toBe(messageQuoteLink({ kind: 'session', sessionId: 's1', itemId: 's1:turn:s3:m' }))
  })

  it('scoped to one conversation, a line counts the hits in every other one and widens to them', async () => {
    await act(async () => updateSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] }))
    await render('回滚')
    expect(remote.messages).toHaveBeenCalledWith('message_search_as', { p_chat_id: GROUP, p_query: '回滚', p_limit: 100 })
    expect(remote.messages).toHaveBeenCalledWith('message_search_as', { p_chat_id: null, p_query: '回滚', p_limit: 100 })
    // What the chip hides is everything dropping it adds: 设计组's message and the task turn (❌ the messages alone).
    const elsewhere = host.querySelector<HTMLElement>('[data-testid=global-search-elsewhere]')!
    expect(elsewhere.textContent).toBe('globalSearch.elsewhere {"count":"2"}')
    await act(async () => elsewhere.click())
    await settle()
    expect(host.querySelector('[data-testid=global-search-elsewhere]')).toBeNull()
    expect(headers()).toEqual(['搜索测试群甲', '发布排查 globalSearch.task', '设计组'])
    expect(options()).toHaveLength(1 + 2)
  })

  it('in a facet, the line counts only what dropping the chip lists in that facet', async () => {
    await act(async () => updateSearchSession({ chips: [{ kind: 'in', chatId: GROUP }], facet: 'message' }))
    await render('回滚')
    const elsewhere = host.querySelector<HTMLElement>('[data-testid=global-search-elsewhere]')!
    expect(elsewhere.textContent).toBe('globalSearch.elsewhere {"count":"1"}')
    await act(async () => elsewhere.click())
    await settle()
    expect(options()).toHaveLength(1 + 1)
  })

  it('says no count from the previous words while these words\' answers are on their way', async () => {
    await act(async () => updateSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] }))
    await render('回滚')
    expect(host.querySelector('[data-testid=global-search-elsewhere]')?.textContent).toBe('globalSearch.elsewhere {"count":"2"}')
    const answers: (() => void)[] = []
    remote.messages.mockImplementation(() => new Promise((resolve) => { answers.push(() => resolve({ data: [rows[0]], error: null })) }))
    await act(async () => updateSearchSession({ text: '回滚脚本' }))
    await settle()
    expect(host.querySelector('[data-testid=global-search-elsewhere]')).toBeNull()
    await act(async () => { for (const answer of answers) answer() })
    await settle()
    // Only this conversation's message now: what the chip hides is the task turn alone.
    expect(host.querySelector('[data-testid=global-search-elsewhere]')?.textContent).toBe('globalSearch.elsewhere {"count":"1"}')
  })

  it('asks for every typed word at once, with no debounce', async () => {
    await render('回')
    remote.messages.mockClear()
    await act(async () => updateSearchSession({ text: '回滚' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(remote.messages).toHaveBeenCalledWith('message_search_as', { p_chat_id: null, p_query: '回滚', p_limit: 100 })
  })

  it('stops the search for words that were typed on, and keeps the one for the words shown', async () => {
    remote.signals.length = 0
    remote.messages.mockImplementation(() => new Promise(() => {}))
    await render('回')
    await act(async () => updateSearchSession({ text: '回滚' }))
    await settle()
    const asked = remote.messages.mock.calls.map(([, args]) => (args as { p_query: string }).p_query)
    expect(asked.slice(-2)).toEqual(['回', '回滚'])
    expect(remote.signals.at(-2)!.aborted).toBe(true)
    expect(remote.signals.at(-1)!.aborted).toBe(false)
    expect(host.querySelector('[role=alert]')).toBeNull()
  })

  it('with nothing typed in one conversation it offers the quick filters; a kind of message is a search with no words', async () => {
    await act(async () => updateSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] }))
    await render('')
    const quick = [...host.querySelectorAll<HTMLElement>('[data-testid=global-search-quick] button')].map((button) => button.dataset.quick)
    expect(quick).toEqual(['member', 'date', 'media', 'file', 'link', 'mention'])
    await act(async () => host.querySelector<HTMLElement>('[data-quick=file]')!.click())
    await settle()
    expect(remote.messages).toHaveBeenCalledWith('message_search_as', { p_chat_id: GROUP, p_query: '', p_limit: 100 })
    expect(options().map((option) => option.textContent)).toEqual([expect.stringContaining('回滚方案.pdf')])
    expect(host.textContent).toContain('globalSearch.kind.file')
  })

  it('@我 lists the messages that mention the signed-in user, in either mention form', async () => {
    const mention = { ...rows[0]!, id: 'mention-row', content: '@[srchu](user:me-1) 回滚之前看一下', sender_user_id: 'u2', sender_name: '小林' }
    remote.messages.mockResolvedValue({ data: [mention, ...rows], error: null })
    await act(async () => updateSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] }))
    await render('')
    await act(async () => host.querySelector<HTMLElement>('[data-quick=mention]')!.click())
    await settle()
    expect(options().map((option) => option.textContent)).toEqual([expect.stringContaining('@srchu 回滚之前看一下')])
    expect(options()[0]!.textContent).not.toContain('user:me-1')
  })

  it('without a conversation in scope the member and date filters are not offered', async () => {
    await render('')
    expect([...host.querySelectorAll<HTMLElement>('[data-testid=global-search-quick] button')].map((button) => button.dataset.quick)).toEqual(['media', 'file', 'link', 'mention'])
  })

  it('a date alone opens that day’s first message of the conversation', async () => {
    remote.firstOfDay.mockResolvedValue({ data: [{ id: OLD }], error: null })
    await act(async () => updateSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] }))
    await render('')
    const input = host.querySelector<HTMLInputElement>('input[type=date]')!
    await act(async () => setDate(input, '2026-10-30'))
    await settle()
    expect(remote.viewFilters).toContainEqual(['messages_view', 'eq', 'chat_id', GROUP])
    expect(remote.viewFilters).toContainEqual(['messages_view', 'neq', 'content_type', 'system'])
    expect(remote.viewFilters).toContainEqual(['messages_view', 'gte', 'created_at', new Date('2026-10-30T00:00:00').toISOString()])
    expect(closed).toBe(1)
    expect(remote.opened).toEqual([conversationLink(GROUP, OLD)])
  })

  it('a date with no message on or after it says so and opens nothing', async () => {
    remote.firstOfDay.mockResolvedValue({ data: [], error: null })
    await act(async () => updateSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] }))
    await render('')
    const input = host.querySelector<HTMLInputElement>('input[type=date]')!
    await act(async () => setDate(input, '2026-11-04'))
    await settle()
    expect(host.querySelector('[role=status]')?.textContent).toBe('globalSearch.noMessageFrom {"date":"2026-11-04"}')
    expect(closed).toBe(0)
  })

  it('opening a message hit opens it, leaves no search state behind but the selection, and remembers the words for this conversation', async () => {
    await act(async () => updateSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] }))
    await render('回滚')
    await act(async () => options()[1]!.click())
    expect(Object.keys(sessionSnapshot()!).sort()).toEqual(['chips', 'facet', 'selectedId', 'text'])
    expect(takeFlashWords(OLD), 'its words wait for that message\'s flash').toBe('回滚')
    expect(remote.opened).toEqual([conversationLink(OTHER, OLD)])
    await act(async () => updateSearchSession({ text: '' }))
    await settle()
    expect(recentWords()).toEqual(['回滚'])
  })

  it('remembers the words of an opened result with nothing in scope, apart from each conversation, and Clear forgets them', async () => {
    await render('回滚')
    await act(async () => options()[0]!.click())
    await act(async () => updateSearchSession({ text: '' }))
    await settle()
    expect(recentWords()).toEqual(['回滚'])
    await act(async () => updateSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] }))
    expect(recentWords(), 'a conversation keeps its own words').toEqual([])
    await act(async () => updateSearchSession({ chips: [] }))
    await act(async () => host.querySelector<HTMLElement>('[data-testid=global-search-recent-clear]')!.click())
    expect(host.querySelector('[data-testid=global-search-recent]')).toBeNull()
  })

  it('without local tasks (the phone) it searches chats only and has no task filter', async () => {
    await render('回滚', false)
    expect(remote.turns).not.toHaveBeenCalled()
    expect([...host.querySelectorAll('[role=tab]')].map((button) => button.textContent!.replace(/\d+$/, ''))).toEqual(['globalSearch.facet.all', 'globalSearch.facet.message', 'globalSearch.facet.file'])
  })
})

describe('names in global search', () => {
  afterEach(() => publishContactSummaries([]))
  const nameRows = () => [...host.querySelectorAll<HTMLElement>('[data-testid=global-search-name]')]

  it('lists the groups and people the words name above the messages; a group opens its conversation', async () => {
    publishContactSummaries([{ id: 'person-1', name: '设计师小林' }])
    await render('设计', false)
    expect(nameRows().map((row) => row.textContent)).toEqual(['设计组', '设计师小林'])
    await act(async () => nameRows()[0]!.click())
    expect(remote.opened).toEqual([conversationLink(OTHER)])
    expect(closed).toBe(1)
  })

  it('finds a topic outside the sidebar message scope and opens it from the input', async () => {
    publishChatSummaries([
      { id: GROUP, kind: 'group', unread_count: 0, name: '当前群' },
      { id: OTHER, kind: 'topic', unread_count: 0, name: '设计定稿' },
    ])
    resetSearchSession({ chips: [{ kind: 'in', chatId: GROUP, contentOnly: true }] })
    await render('设计')
    expect(nameRows().map(row => row.textContent)).toEqual(['设计定稿'])
    expect(sessionSnapshot()?.chips).toEqual([{ kind: 'in', chatId: GROUP, contentOnly: true }])
    const input = host.querySelector<HTMLInputElement>('[data-testid=global-search-input]')!
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(remote.opened).toEqual([conversationLink(OTHER)])
  })

  it('a person opens their contact details without creating a conversation', async () => {
    publishContactSummaries([{ id: 'person-1', name: '设计师小林' }])
    const openContact = vi.fn()
    window.addEventListener(UI_EVENTS.openContact, openContact)
    try {
      await render('小林', false)
      await act(async () => nameRows()[0]!.click())
      expect((openContact.mock.calls[0]![0] as CustomEvent).detail).toBe('person-1')
      expect(remote.opened).toEqual([])
    } finally { window.removeEventListener(UI_EVENTS.openContact, openContact) }
  })

  it('a name alone is not "nothing found"; explicitly scoped searches omit names and the desktop includes them', async () => {
    remote.messages.mockResolvedValue({ data: [], error: null })
    await render('设计组', false)
    expect(nameRows()).toHaveLength(1)
    expect(host.textContent).not.toContain('globalSearch.emptyFor')
    await act(async () => updateSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] }))
    await settle()
    expect(nameRows()).toHaveLength(0)
    resetSearchSession()
    await render('设计组')
    expect(nameRows()).toHaveLength(1)
  })
})

describe('quick-filter kinds', () => {
  const kinds = (row: { content_type: string; content: string | null; file_item_id: string | null }) => [...messageKinds(row, 'me-1')].sort()
  it('tells pictures and videos from other files, links from attachments, and finds an @ of me in either mention form', () => {
    const picture = ['[附件] 海报.png', '[URL] https://db.example/a.png', '[Size] 100', '[Kind] image'].join('\n')
    const video = ['[附件] 展览.mp4', '[URL] https://db.example/a.mp4', '[Size] 100', '[Kind] file'].join('\n')
    const sheet = ['[附件] 预算.xlsx', '[URL] https://db.example/a.xlsx', '[Size] 100', '[Kind] file'].join('\n')
    expect(kinds({ content_type: 'attachment', content: picture, file_item_id: null })).toEqual(['media'])
    expect(kinds({ content_type: 'attachment', content: video, file_item_id: null })).toEqual(['media'])
    expect(kinds({ content_type: 'attachment', content: sheet, file_item_id: null })).toEqual(['file'])
    expect(kinds({ content_type: 'text', content: '看这个 https://example.com/x', file_item_id: null })).toEqual(['link'])
    expect(kinds({ content_type: 'text', content: '@[小明](user:me-1) 你看下', file_item_id: null })).toEqual(['mention'])
    expect(kinds({ content_type: 'text', content: '@user:me-1 在吗', file_item_id: null })).toEqual(['mention'])
    expect(kinds({ content_type: 'text', content: '@[别人](user:other) 普通一句', file_item_id: null })).toEqual([])
  })
})


describe('picking a sender or a conversation', () => {
  const people = [{ id: 'u2', name: '小林', type: 'human' as const }, { id: 'u1', name: '阿威', type: 'human' as const }, { id: 'a1', name: 'Codex 1', type: 'agent' as const }]
  const candidates = () => [...host.querySelectorAll<HTMLElement>('[data-testid=global-search-scope-candidates] [data-testid=global-search-name]')]
  const names = () => candidates().map((row) => row.textContent)
  beforeEach(() => {
    roster.humans = [{ id: 'u2', type: 'human' }, { id: 'u1', type: 'human' }, { id: 'me-1', type: 'human' }]
    roster.agents = [{ id: 'a1', type: 'agent' }]
    publishIdentityDirectory({ 'me-1': displayIdentity('me-1', { display_name: '我自己' }), u1: displayIdentity('u1', { display_name: '阿威' }), u2: displayIdentity('u2', { display_name: '小林' }),
      a1: displayIdentity('a1', { display_name: 'Codex 1', type: 'agent' }) }, ensureIdentity)
  })
  const input = () => host.querySelector<HTMLInputElement>('[data-testid=global-search-input]')!
  const key = (k: string) => act(async () => { input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })) })

  it('Member lists the conversation’s people in the @ order, me last, and searches for nothing meanwhile', async () => {
    await act(async () => updateSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] }))
    await render('')
    remote.messages.mockClear()
    await act(async () => host.querySelector<HTMLElement>('[data-quick=member]')!.click())
    await settle()
    const order = rankMentionCandidates(people, '', { chatId: GROUP, currentUserId: 'me-1', messages: [], now: Date.now() }).map((member) => member.name)
    expect(names()).toEqual([...order, '我自己'])
    expect(host.querySelector('[data-testid=global-search-quick]')).toBeNull()
    expect(remote.messages).not.toHaveBeenCalled()
  })

  it('typing after from: narrows the list; picking a person makes a sender chip that filters the results', async () => {
    await act(async () => updateSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] }))
    await render('from:阿')
    expect(names()).toEqual(['阿威'])
    await act(async () => candidates()[0]!.click())
    await settle()
    expect(sessionSnapshot()?.text).toBe('')
    expect(sessionSnapshot()?.chips).toEqual([{ kind: 'in', chatId: GROUP }, { kind: 'from', userId: 'u1', name: '阿威' }])
    expect(host.querySelector('[data-testid=global-search-scope-candidates]')).toBeNull()
    expect(options().map((option) => option.textContent)).toEqual([expect.stringContaining(rows[0].content)])
  })

  it('arrow keys move through the list and Enter picks, keeping the words typed before it', async () => {
    await act(async () => updateSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] }))
    await render('回滚 from:')
    const expected = rankMentionCandidates(people, '', { chatId: GROUP, currentUserId: 'me-1', messages: [], now: Date.now() })[1]!
    await key('ArrowDown')
    await key('Enter')
    await settle()
    expect(sessionSnapshot()?.text).toBe('回滚')
    expect(sessionSnapshot()?.chips).toContainEqual({ kind: 'from', userId: expected.id, name: expected.name })
  })

  it('outside a conversation from: offers everyone known, as from:<name> resolves', async () => {
    await render('from:小')
    expect(names()).toEqual(['小林'])
  })

  it('in: lists conversations by name and picking one scopes the search to it', async () => {
    await render('in:设')
    expect(names()).toEqual(['设计组'])
    await act(async () => candidates()[0]!.click())
    await settle()
    expect(sessionSnapshot()?.chips).toEqual([{ kind: 'in', chatId: OTHER }])
  })
})
