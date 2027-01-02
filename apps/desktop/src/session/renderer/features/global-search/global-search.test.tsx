// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { ingestMessages } from '@/lib/messageIngest'
import { announceMessageGone } from '@/lib/messageGone'
import { QueryClientProvider, focusManager, onlineManager } from '@tanstack/react-query'
import type { Session as RendererSession } from '@supabase/supabase-js'
import { link } from '@/lib/connection/link'
import { publishRendererSession } from '@/lib/sessionPublication'
import { queryClient as replicaClient, readToldAgain } from '@/lib/replica'
import React, { act } from 'react'
import { runInAction } from 'mobx'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { conversationLink } from '@gugu/core/shared/ui/guguLink'
import { messageQuoteLink } from '@gugu/core/shared/ui/messageQuote'
import { publishChatSummaries, publishContactAliases, publishContactSummaries } from '@/lib/chatSummariesBridge'
import { UI_EVENTS } from '@/lib/uiEvents'
import { takeSessionReveal } from '@/hooks/useSourceMessageReveal'
import { takeFlashWords } from '@/lib/sourceMessageReveal'
import type { SessionTurnHit } from '@shared/core/search'
import { GlobalSearch } from './global-search'
import { GoTo } from '../command-palette/go-to'
import { resetSearchSession, updateSearchSession, useSearchSession, type SearchSession } from './search-session'
import { installIdentityDirectoryBridge, publishIdentityDirectory } from '@/lib/identityDirectoryBridge'
import { publishSelfIdentity } from '@/lib/selfIdentityBridge'
import { displayIdentity, unread } from '../../../../../../../tests/support/testHarness'
import { sessionAgentBindings } from '../sessions/stores/session-agent-bindings'
import { installPhoneImeDismiss } from '@/mobile/usePhoneImeDismiss'
import { viewStateCache } from '@renderer/lib/stores/view-state-cache'
import { rankMentionCandidates } from '@/lib/mentionRanking'
import { AVATAR_PX } from '@/components/Avatar'

const remote = vi.hoisted(() => ({ opened: [] as unknown[], turns: vi.fn(), indexStatus: vi.fn(), messages: vi.fn(), signals: [] as AbortSignal[], starSets: [] as unknown[], firstOfDay: vi.fn(), viewFilters: [] as unknown[][] }))
const starBus = vi.hoisted(() => vi.fn<typeof import('@/lib/connection').listenAccount>())
vi.mock('@/lib/connection', () => ({ listenAccount: (...args: Parameters<typeof starBus>) => { starBus(...args); return () => {} } }))
vi.mock('@/lib/guguLinks', () => ({
  followLink: (target: unknown) => { remote.opened.push(target); return true },
  openLinkTarget: async (target: unknown) => { remote.opened.push(target) },
  besideLink: (raw: string) => ({ link: raw, beside: true }),
}))
// The group roster replica's answer (ids only, as the server sends it): fixed here. The names come from the identity
// directory the panel reads, and the order from the @ ranking, both for real.
const roster = vi.hoisted(() => ({ humans: [] as { id: string; type: 'human' }[], agents: [] as { id: string; type: 'agent' }[] }))
vi.mock('@/hooks/useRoomCollab', async (original) => ({
  ...await original<typeof import('@/hooks/useRoomCollab')>(),
  useRoomCollab: (chatId: string | null) => ({ snapshot: chatId ? roster : null, error: null, reload: async () => {}, authorityRevision: 0 }),
}))
vi.mock('@renderer/lib/ipc', async (original) => ({
  ...await original<typeof import('@renderer/lib/ipc')>(),
  rpc: { search: { taskTurns: remote.turns, taskTurnIndexStatus: remote.indexStatus, commandPalette: async () => [] } },
}))
vi.mock('@/lib/archiveOwnedAgent', () => ({}));
vi.mock('@/lib/supabase', () => ({ chatDb: { rpc: (...args: unknown[]) => args[0] === 'message_star_set'
  ? (remote.starSets.push(args[1]), Promise.resolve({ error: null }))
  : ({ abortSignal: (signal: AbortSignal) => { remote.signals.push(signal); return remote.messages(...args) } }), from: (table: string) => {
  // The one REST read: messages_view, filtered and ordered, first row (firstMessageOn). Records the filters it was given.
  const chain: Record<string, (...args: unknown[]) => unknown> = {}
  for (const name of ['select', 'eq', 'neq', 'not', 'is', 'gte', 'gt', 'order']) chain[name] = (...args: unknown[]) => { remote.viewFilters.push([table, name, ...args]); return chain }
  chain.limit = async () => remote.firstOfDay()
  return chain
} } }))
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string, params?: object) => params ? `${key} ${JSON.stringify(params)}` : key }) }))

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
Element.prototype.scrollIntoView ??= () => {}

const GROUP = '0b1e7c1a-0000-4000-8000-000000000001'
const OTHER = '0b1e7c1a-0000-4000-8000-000000000002'
const NEW = '0b1e7c1a-0000-4000-8000-0000000000aa'
const OLD = '0b1e7c1a-0000-4000-8000-0000000000bb'
const turn: SessionTurnHit = { sessionId: 's1', projectId: 'p1', title: '发布排查', archived: false, itemId: 's1:turn:s3:m', role: 'assistant', excerpt: '已经把回滚开关打开了', at: '2026-10-31 08:00:00' }
const rows = [
  { id: NEW, chat_id: GROUP, sender_user_id: 'u1', sender_name: '阿威', content_type: 'text', content: '收到，回滚脚本已经演练过', created_at: '2026-10-31T09:00:00Z', file_item_id: null, seq: 41, starred: false, mentions_reader: false },
  { id: OLD, chat_id: OTHER, sender_user_id: 'u2', sender_name: '小林', content_type: 'attachment', content: '回滚方案.pdf', created_at: '2026-10-30T09:00:00Z', file_item_id: 'f1', seq: 7, starred: false, mentions_reader: false },
]
const systemRow = { ...rows[0]!, id: 'system-row', sender_user_id: null, sender_name: '未知用户', content_type: 'system', content: 'Codex 1 加入了群聊' }

let host: HTMLDivElement
let root: Root
let closed = 0
function setNetwork(online: boolean) {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)
  window.dispatchEvent(new Event(online ? 'online' : 'offline'))
  onlineManager.setOnline(online)
  link.os(online)
}
// Synthetic identity only: no token, network, real account or profile.
const signIn = (id: string) => publishRendererSession('SIGNED_IN', { user: { id } } as RendererSession)
const ensureIdentity = vi.fn()
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // Debounce, query notifications and indexing polls keep their real intervals on a virtual clock.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  remote.opened = []
  remote.starSets = []
  closed = 0
  remote.turns.mockReset().mockResolvedValue([turn])
  remote.indexStatus.mockReset().mockResolvedValue({ state: 'ready' })
  starBus.mockClear()
  focusManager.setFocused(true)
  setNetwork(true)
  remote.messages.mockReset().mockResolvedValue({ data: rows, error: null })
  remote.firstOfDay.mockReset(); remote.viewFilters = []
  publishSelfIdentity({ userId: 'me-1', displayName: null, guguNumber: null })
  signIn('me-1')
  localStorage.clear(); viewStateCache.forget('view:')
  installIdentityDirectoryBridge()
  publishIdentityDirectory({}, ensureIdentity.mockReset())
  runInAction(() => sessionAgentBindings.bindings.clear())
  publishChatSummaries([
    { id: GROUP, kind: 'group', ...unread(0), name: '搜索测试群甲', last_message_at: '2026-10-31T00:00:00Z' },
    { id: OTHER, kind: 'group', ...unread(0), name: '设计组', last_message_at: '2026-10-31T00:00:00Z' },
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
    vi.restoreAllMocks()
    vi.clearAllTimers()
    vi.useRealTimers()
  }
})

// The typed words are asked at once (no debounce); the two queries answer on the next turns.
const settle = async () => { for (let round = 0; round < 3; round++) await act(async () => { await vi.advanceTimersByTimeAsync(120) }) }
/** A result row's name (the face before it draws a group's initials). */
const rowTitle = (row: Element) => row.querySelector('.gg-list-row-title')?.textContent ?? null

async function render(text: string, sessions = true) {
  await act(async () => root.render(<QueryClientProvider client={replicaClient}><GlobalSearch sessions={sessions} onClose={() => {}} onOpen={() => { closed++ }} /><SessionProbe /></QueryClientProvider>))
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
/** The task turn's row: it matches the words where the fixture's chat rows do not, so relevance can put it anywhere. */
const taskOption = () => host.querySelector<HTMLElement>('[role=option][data-id^="t:"]')!
const recentWords = () => [...host.querySelectorAll<HTMLElement>('[data-testid=global-search-recent] button:not([data-testid=global-search-recent-clear])')].map((button) => button.textContent)
const headers = () => [...host.querySelectorAll<HTMLElement>('[role=listbox] [data-search-scope]')].map((button) => button.textContent)


it('shows the words of a voice message hit, not how its row is stored', async () => {
  remote.messages.mockResolvedValue({ data: [{ ...rows[0], content_type: 'attachment', file_item_id: 'f2',
    content: '[附件] voice.m4a (audio/mp4)\n[语音] durationMs=2100\n[转写] 回滚脚本下午三点跑' }], error: null })
  await render('回滚', false)
  expect(options()[0]!.textContent).toContain('回滚脚本下午三点跑')
  expect(host.textContent).not.toContain('durationMs')
})

it('removes a hidden hit from cached and fresh search results on this device', async () => {
  const hidden = { ...rows[0], id: 'locally-hidden-result', content: 'a hidden hit' }
  remote.messages.mockResolvedValue({ data: [hidden, rows[1]], error: null })
  await render('first search', false)
  expect(host.textContent).toContain(hidden.content)
  await act(async () => {
    await ingestMessages('me-1', { writes: [{ type: 'delete', chatId: GROUP, id: hidden.id }] })
    announceMessageGone(GROUP, undefined, { accountId: 'me-1', messageId: hidden.id })
  })
  await settle()
  expect(host.textContent).not.toContain(hidden.content)
  await act(async () => updateSearchSession({ text: 'second search' }))
  await settle()
  expect(host.textContent).toContain(rows[1].content)
  expect(host.textContent).not.toContain(hidden.content)
})

it('does not reuse another account message search', async () => {
  await render('回滚', false)
  expect(host.textContent).toContain(rows[0].content)
  const calls = remote.messages.mock.calls.length
  const old = options()[0]!
  const response = Promise.withResolvers<{ data: typeof rows; error: null }>()
  remote.messages.mockReturnValue(response.promise)
  await act(async () => { publishSelfIdentity({ userId: 'other-account', displayName: null, guguNumber: null }); signIn('other-account') })
  expect(old.isConnected).toBe(false)
  expect(options()).toHaveLength(0)
  await act(async () => {
    old.click()
    host.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  expect(remote.opened).toEqual([])
  await act(async () => response.resolve({ data: [rows[1]!], error: null }))
  await settle()
  expect(host.textContent).not.toContain(rows[0].content)
  expect(options()[0]?.textContent).toContain('回滚方案.pdf')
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
    expect(image?.style.width).toBe(`${AVATAR_PX.sm}px`)
    expect(image?.style.height).toBe(`${AVATAR_PX.sm}px`)
    expect(!!options()[0]!.querySelector('[data-agent]')).toBe(type === 'agent')
  })

  it('writes the sender\'s own name on their default face, in a colour a rename keeps', async () => {
    const face = () => options()[0]!.querySelector('[data-face="human"]')!
    publishIdentityDirectory({ u1: displayIdentity('u1', { display_name: 'Ann Lee', avatar: null }) }, ensureIdentity)
    await render('回滚')
    expect(face().textContent).toBe('AL')
    const colour = face().querySelector('rect')!.getAttribute('fill')
    await act(async () => publishIdentityDirectory({ u1: displayIdentity('u1', { display_name: 'Renamed', avatar: null }) }, ensureIdentity))
    expect(face().textContent).toBe('R')
    expect(face().querySelector('rect')!.getAttribute('fill')).toBe(colour)
  })

  it('replaces a missing identity placeholder without querying again or changing the selected result', async () => {
    await render('回滚')
    const input = host.querySelector<HTMLInputElement>('[data-testid=global-search-input]')!
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    const selected = options().find((option) => option.getAttribute('aria-selected') === 'true')
    expect(ensureIdentity).toHaveBeenCalledWith(['u1'])
    expect(options()[0]!.querySelector('[data-face="human"]')).not.toBeNull()
    const messageCalls = remote.messages.mock.calls.length
    const sessionCalls = remote.turns.mock.calls.length
    await act(async () => publishIdentityDirectory({ u1: displayIdentity('u1', { avatar: photo }) }, ensureIdentity))
    expect(options()[0]!.querySelector('img')?.getAttribute('src')).toBe(photo)
    expect(options().find((option) => option.getAttribute('aria-selected') === 'true')).toBe(selected)
    expect(remote.messages).toHaveBeenCalledTimes(messageCalls)
    expect(remote.turns).toHaveBeenCalledTimes(sessionCalls)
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

  it('wears my own face on my side of a task, not the agent bound to it', async () => {
    sessionAgentBindings.note('s1', 'agent')
    publishIdentityDirectory({ agent: displayIdentity('agent', { type: 'agent', avatar: photo }) }, ensureIdentity)
    remote.turns.mockResolvedValue([{ ...turn, role: 'user' }])
    await render('回滚')
    expect(options()[1]!.textContent).toContain('globalSearch.you')
    expect(options()[1]!.querySelector('[data-face="human"] svg')?.getAttribute('aria-label')).toBe('globalSearch.you')
    expect(options()[1]!.querySelector('img')).toBeNull()
  })
})

describe('global search panel', () => {
  it('shows only a group reply destination when a search hit was sent to the owner in a group', async () => {
    remote.turns.mockResolvedValue([{ ...turn, excerpt: 'private owner group reply', activity: { kind: 'sent', id: 'send', addresses: {
      target: { kind: 'chat', conversationId: GROUP, whisper: false }, recipients: ['user:me-1'], confirmed: true, chatKind: 'group', replyTo: null,
    } } }])
    await render('private')
    expect(host.innerHTML).not.toContain('private owner group reply')
    expect(host.textContent).not.toContain('private owner group reply')
    expect(taskOption().textContent).toContain('搜索测试群甲')
  })

  it('keeps an activity search hit without rendering its body in text, title or accessible labels', async () => {
    const { readDeliveryEnvelope } = await import('@gugu/core/local/agent/deliveryEnvelope')
    const facts = readDeliveryEnvelope('<gugu_delivery route="chat" from="Worker" from_id="user:worker" from_type="agent"><![CDATA[private folded body]]></gugu_delivery>')!.segments.map(part => part.facts)
    remote.turns.mockResolvedValue([{ ...turn, role: 'user', excerpt: 'private folded body', activity: { kind: 'received', id: 'input', facts } }])
    await render('private')
    expect(host.innerHTML).not.toContain('private folded body')
    expect(host.textContent).not.toContain('private folded body')
    expect(options()).toHaveLength(3)
    expect(taskOption().textContent).toContain('Worker')
    await act(async () => taskOption().click())
    expect(takeSessionReveal('s1')).toBe(messageQuoteLink({ kind: 'session', sessionId: 's1', itemId: turn.itemId }))
  })

  it('a from chip asks the database for that sender\'s messages, beyond the newest 100 (U-from)', async () => {
    // System notices are never results (the panel leaves them out of what the database returns).
    remote.messages.mockResolvedValue({ data: [systemRow, rows[0]], error: null })
    await act(async () => updateSearchSession({ chips: [{ kind: 'from', userId: 'u1', name: '阿威' }] }))
    await render('回滚')
    expect(options()).toHaveLength(1)
    expect(options()[0]!.textContent).toContain('阿威')
    expect(remote.turns).not.toHaveBeenCalled()
    expect(remote.messages).toHaveBeenCalledWith('message_search_as', { p_chat_id: null, p_query: '回滚', p_limit: 100, p_from: ['u1'], p_starred: false, p_kinds: null })
  })

  it('the starred filter asks the database for my stars: with no words, my starred messages, newest first', async () => {
    remote.messages.mockResolvedValue({ data: [{ ...rows[1]!, starred: true }], error: null })
    await act(async () => updateSearchSession({ chips: [{ kind: 'type', type: 'starred' }] }))
    await render('')
    expect(options()).toHaveLength(1)
    expect(options()[0]!.textContent).toContain('小林')
    expect(remote.messages).toHaveBeenCalledWith('message_search_as', { p_chat_id: null, p_query: '', p_limit: 100, p_from: null, p_starred: true, p_kinds: null })
  })

  it('refreshes an open starred search on another device’s change and when the account’s pushes stand again', async () => {
    remote.messages.mockResolvedValue({ data: [], error: null })
    await act(async () => updateSearchSession({ chips: [{ kind: 'in', chatId: GROUP }, { kind: 'type', type: 'starred' }] }))
    await render('')
    const bus = starBus.mock.calls.find(([owner, event]) => owner === 'me-1' && event === 'star_changed')!
    expect(options()).toHaveLength(0)
    remote.messages.mockResolvedValue({ data: [{ ...rows[0]!, starred: true }], error: null })
    await act(async () => bus[2]({}))
    await settle()
    expect(options()).toHaveLength(1)
    remote.messages.mockResolvedValue({ data: [], error: null })
    await act(async () => { await readToldAgain('events') })
    await settle()
    expect(options()).toHaveLength(0)
  })

  it('a starred hit shows its star without the starred filter; only the star unstars, and the row is not opened', async () => {
    remote.messages.mockResolvedValue({ data: [{ ...rows[0]!, starred: true }, rows[1]], error: null })
    await render('回滚', false)
    const stars = () => [...host.querySelectorAll<HTMLElement>('[data-testid=global-search-star]')]
    expect(stars()).toHaveLength(1)
    expect(stars()[0]!.dataset.starred).toBe('true')
    expect(stars()[0]!.tabIndex).toBe(-1)
    expect(stars()[0]!.closest('[role=option]')).toBeNull()
    remote.messages.mockResolvedValue({ data: rows, error: null })
    await act(async () => stars()[0]!.click())
    await settle()
    expect(remote.starSets).toEqual([{ p_message_id: NEW, p_starred: false }])
    expect(remote.opened).toEqual([])
    expect(closed).toBe(0)
    // The search read again (the row is unstarred now) and the star stays, hollow, where it was; a second click stars it again.
    expect(stars()).toHaveLength(1)
    expect(stars()[0]!.dataset.starred).toBeUndefined()
    await act(async () => stars()[0]!.click())
    await settle()
    expect(remote.starSets).toEqual([{ p_message_id: NEW, p_starred: false }, { p_message_id: NEW, p_starred: true }])
    expect(stars()[0]!.dataset.starred).toBe('true')
  })

  it('Enter on a selected starred hit opens it and leaves its star alone', async () => {
    remote.messages.mockResolvedValue({ data: [{ ...rows[0]!, starred: true }], error: null })
    await render('回滚', false)
    const input = host.querySelector<HTMLInputElement>('[data-testid=global-search-input]')!
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(remote.opened).toEqual([conversationLink(GROUP, NEW)])
    expect(remote.starSets).toEqual([])
  })

  it('in a starred search an unstarred row stays, dimmed, with the count, until the words change', async () => {
    const starred = rows.map((row) => ({ ...row, starred: true }))
    remote.messages.mockResolvedValue({ data: starred, error: null })
    await act(async () => updateSearchSession({ chips: [{ kind: 'type', type: 'starred' }] }))
    await render('回滚', false)
    expect(options()).toHaveLength(2)
    const countBefore = tab('globalSearch.facet.all').textContent
    expect(countBefore).toBe('globalSearch.facet.all2')
    remote.messages.mockResolvedValue({ data: [starred[1]], error: null })
    await act(async () => host.querySelector<HTMLElement>('[data-testid=global-search-star]')!.click())
    await settle()
    expect(remote.messages.mock.calls.at(-1)?.[1]).toMatchObject({ p_starred: true })
    expect(options()).toHaveLength(2)
    expect(options()[0]!.parentElement!.className).toContain('opacity-45')
    // The star that puts it back is not dimmed with the row.
    expect(host.querySelector<HTMLElement>('[data-testid=global-search-star]')!.closest('.opacity-45')).toBeNull()
    expect(tab('globalSearch.facet.all').textContent).toBe(countBefore)
    await act(async () => updateSearchSession({ text: '回滚 ' }))
    await settle()
    expect(options()).toHaveLength(1)
  })

  it('a hold ends with its search: changing the words and coming back reads them afresh, without the held row', async () => {
    const starred = rows.map((row) => ({ ...row, starred: true }))
    remote.messages.mockResolvedValue({ data: starred, error: null })
    await act(async () => updateSearchSession({ chips: [{ kind: 'type', type: 'starred' }] }))
    await render('回滚', false)
    remote.messages.mockResolvedValue({ data: [starred[1]], error: null })
    await act(async () => host.querySelector<HTMLElement>('[data-testid=global-search-star]')!.click())
    await settle()
    expect(options()).toHaveLength(2)
    await act(async () => updateSearchSession({ text: '回滚方案' }))
    await settle()
    await act(async () => updateSearchSession({ text: '回滚' }))
    await settle()
    expect(options()).toHaveLength(1)
    expect(host.querySelector('.opacity-45')).toBeNull()
    expect(tab('globalSearch.facet.all').textContent).toBe('globalSearch.facet.all1')
  })

  it('a filter with no words that finds nothing says so: no stars yet, or nothing matching; ❌ "type words"', async () => {
    remote.messages.mockResolvedValue({ data: [], error: null })
    await act(async () => updateSearchSession({ chips: [{ kind: 'type', type: 'starred' }] }))
    await render('')
    expect(host.textContent).toContain('globalSearch.noStarred')
    await act(async () => updateSearchSession({ chips: [{ kind: 'type', type: 'file' }] }))
    await settle()
    expect(host.textContent).toContain('globalSearch.noneForFilters')
  })

  it('offline, one conversation is not searched either: it says so (no local index)', async () => {
    setNetwork(false)
    remote.messages.mockRejectedValue(new Error('no network'))
    resetSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] })
    await render('orchid', false)
    // Sent once each, here and for the count elsewhere, and not again by itself.
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(remote.messages.mock.calls.map(([, args]) => args.p_chat_id)).toEqual([GROUP, null])
    expect(host.querySelector('[role="status"][data-testid="awaiting-network"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="global-search-pending"]')).toBeNull()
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

  it('offline, an unscoped cloud search is sent once, then waits for the network', async () => {
    setNetwork(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000) }) // down long enough to be shown so (@@@shown-down)
    remote.messages.mockRejectedValue(new Error('no network'))
    await render('orchid', false)
    expect(replicaClient.getQueryCache().find({ queryKey: ['messageSearch', 'me-1', 'orchid', null, null, false, []] })?.state.fetchStatus).toBe('paused')
    expect(remote.messages).toHaveBeenCalledTimes(1)
    // Said, ❌ three placeholder rows for as long as the network is away.
    expect(host.querySelector('[role="status"][data-testid="awaiting-network"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="global-search-pending"]')).toBeNull()
  })

  it('without a signed-in account nothing is searched, and it says to sign in (❌ placeholders, ❌ no results)', async () => {
    publishSelfIdentity(null)
    publishRendererSession('SIGNED_OUT', null)
    resetSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] })
    await render('orchid')
    expect(host.querySelector('[role=alert]')?.textContent).toMatch(/Sign in to search|登录后/)
    expect(host.querySelector('[data-testid="global-search-pending"]')).toBeNull()
    expect(host.textContent).not.toContain('globalSearch.emptyFor')
    expect(remote.messages).not.toHaveBeenCalled()
  })

  it('online, searches one conversation in the cloud, so rows never stored on this device are found', async () => {
    remote.messages.mockResolvedValue({ data: [{ ...rows[0]!, id: 'never-stored', content: 'orchid only in the cloud' }], error: null })
    resetSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] })
    await render('orchid')
    expect(remote.messages).toHaveBeenCalledWith('message_search_as', { p_chat_id: GROUP, p_query: 'orchid', p_limit: 100, p_from: null, p_starred: false, p_kinds: null })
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
  it('lists chat messages and task content, equally matched ones newest first, grouped by where they were said, the whole word highlighted', async () => {
    await render('回滚')
    expect(remote.messages).toHaveBeenCalledWith('message_search_as', { p_chat_id: null, p_query: '回滚', p_limit: 100, p_from: null, p_starred: false, p_kinds: null })
    expect(remote.turns).toHaveBeenCalledWith({ query: '回滚', limit: 100 })
    expect(headers()).toEqual(['搜索测试群甲', '发布排查globalSearch.task', '设计组'])
    expect(options().map((option) => option.querySelector('mark')?.textContent)).toEqual(['回滚', '回滚', '回滚'])
    expect(tab('globalSearch.facet.all').textContent).toBe('globalSearch.facet.all3')
    expect(tab('globalSearch.facet.message').textContent).toBe('globalSearch.facet.message2')
    expect(tab('globalSearch.facet.file').textContent).toBe('globalSearch.facet.file1')
  })

  it('searching everywhere puts a whole-word hit before a newer one inside a longer word; one conversation stays newest first', async () => {
    const whole = { ...rows[0]!, id: 'whole-word', content: 'the deploy is done', created_at: '2026-10-20T09:00:00Z' }
    const inside = { ...rows[0]!, id: 'inside-word', content: 'redeployed again', created_at: '2026-10-31T09:00:00Z' }
    remote.messages.mockResolvedValue({ data: [inside, whole], error: null })
    await render('deploy', false)
    expect(options().map((option) => option.textContent)).toEqual([expect.stringContaining('the deploy is done'), expect.stringContaining('redeployed again')])
    await act(async () => updateSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] }))
    await settle()
    expect(options().map((option) => option.textContent)).toEqual([expect.stringContaining('redeployed again'), expect.stringContaining('the deploy is done')])
  })

  it('leaves Tab and Shift+Tab native so search actions can be reached', async () => {
    await render('')
    const input = host.querySelector<HTMLInputElement>('[data-testid=global-search-input]')!
    expect(host.querySelector('button[data-quick]')).toBeInstanceOf(HTMLButtonElement)
    for (const shiftKey of [false, true]) {
      const press = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true })
      await act(async () => { input.dispatchEvent(press) })
      expect(press.defaultPrevented).toBe(false)
    }
  })

  it('offers one facet Tab stop and preserves keyboard filtering by arrows', async () => {
    await render('回滚')
    const all = tab('globalSearch.facet.all')
    const message = tab('globalSearch.facet.message')
    all.focus()
    expect([all.tabIndex, message.tabIndex]).toEqual([0, -1])
    await act(async () => { all.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
    expect(document.activeElement).toBe(message)
    expect(message.getAttribute('aria-selected')).toBe('true')
    expect([all.tabIndex, message.tabIndex]).toEqual([-1, 0])
    expect(options()).toHaveLength(2)
    await act(async () => { message.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
    expect(document.activeElement).toBe(tab('globalSearch.facet.task'))
    expect(options().map((option) => option.textContent)).toEqual([expect.stringContaining('已经把回滚开关打开了')])
  })

  it('a group header narrows to that conversation, asking the cloud for that chat only and listing no task', async () => {
    await render('回滚')
    remote.turns.mockClear()
    await act(async () => [...host.querySelectorAll<HTMLElement>('[role=listbox] [data-search-scope]')][0]!.click())
    await settle()
    expect(remote.messages).toHaveBeenCalledWith('message_search_as', { p_chat_id: GROUP, p_query: '回滚', p_limit: 100, p_from: null, p_starred: false, p_kinds: null })
    // The same words' task answer is the one already read (it counts toward the line below the list): ❌ asked again.
    expect(remote.turns).not.toHaveBeenCalled()
    expect(options().map((option) => option.textContent)).not.toContainEqual(expect.stringContaining('已经把回滚开关打开了'))
  })

  it('typed in: resolves to a conversation by name; an unknown one finds nothing instead of searching everywhere', async () => {
    await render('in:设计 回滚')
    expect(remote.messages).toHaveBeenCalledWith('message_search_as', { p_chat_id: OTHER, p_query: '回滚', p_limit: 100, p_from: null, p_starred: false, p_kinds: null })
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
    expect(takeSessionReveal('s1')).toBe(messageQuoteLink({ kind: 'session', sessionId: 's1', itemId: 's1:turn:s3:m' }))
  })

  it('scoped to one conversation, a line counts the hits in every other one and widens to them', async () => {
    await act(async () => updateSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] }))
    await render('回滚')
    expect(remote.messages).toHaveBeenCalledWith('message_search_as', { p_chat_id: GROUP, p_query: '回滚', p_limit: 100, p_from: null, p_starred: false, p_kinds: null })
    expect(remote.messages).toHaveBeenCalledWith('message_search_as', { p_chat_id: null, p_query: '回滚', p_limit: 100, p_from: null, p_starred: false, p_kinds: null })
    // What the chip hides is everything dropping it adds: 设计组's message and the task turn (❌ the messages alone).
    const elsewhere = host.querySelector<HTMLElement>('[data-testid=global-search-elsewhere]')!
    expect(elsewhere.textContent).toBe('globalSearch.elsewhere {"count":"2"}')
    await act(async () => elsewhere.click())
    await settle()
    expect(host.querySelector('[data-testid=global-search-elsewhere]')).toBeNull()
    expect(headers()).toEqual(['搜索测试群甲', '发布排查globalSearch.task', '设计组'])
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

  it('scoped to one conversation, no line when every other conversation has none (❌ "0 more")', async () => {
    remote.messages.mockResolvedValue({ data: [rows[0]], error: null })
    await act(async () => updateSearchSession({ chips: [{ kind: 'in', chatId: GROUP }], facet: 'message' }))
    await render('回滚')
    expect(options()).toHaveLength(1)
    expect(host.querySelector('[data-testid=global-search-elsewhere]')).toBeNull()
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
    expect(remote.messages).toHaveBeenCalledWith('message_search_as', { p_chat_id: null, p_query: '回滚', p_limit: 100, p_from: null, p_starred: false, p_kinds: null })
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
    expect(quick).toEqual(['member', 'date', 'media', 'file', 'link', 'mention', 'starred'])
    // The database picks the files (p_kinds), past the newest page too: the panel shows what it returns.
    remote.messages.mockResolvedValue({ data: [rows[1]], error: null })
    await act(async () => host.querySelector<HTMLElement>('[data-quick=file]')!.click())
    await settle()
    expect(remote.messages).toHaveBeenCalledWith('message_search_as', { p_chat_id: GROUP, p_query: '', p_limit: 100, p_from: null, p_starred: false, p_kinds: ['file'] })
    expect(options().map((option) => option.textContent)).toEqual([expect.stringContaining('回滚方案.pdf')])
    expect(host.textContent).toContain('globalSearch.kind.file')
  })

  it('@我 asks the database for the messages that mention the signed-in user, and shows the mention as a name', async () => {
    const mention = { ...rows[0]!, id: 'mention-row', content: '@[srchu](user:me-1) 回滚之前看一下', sender_user_id: 'u2', sender_name: '小林' }
    remote.messages.mockResolvedValue({ data: [mention], error: null })
    await act(async () => updateSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] }))
    await render('')
    await act(async () => host.querySelector<HTMLElement>('[data-quick=mention]')!.click())
    await settle()
    expect(remote.messages).toHaveBeenLastCalledWith('message_search_as', { p_chat_id: GROUP, p_query: '', p_limit: 100, p_from: null, p_starred: false, p_kinds: ['mention'] })
    expect(options().map((option) => option.textContent)).toEqual([expect.stringContaining('@srchu 回滚之前看一下')])
    expect(options()[0]!.textContent).not.toContain('user:me-1')
  })

  it('everywhere, a message that calls me ranks first by what the database says, not by an id in its text', async () => {
    // An @ is stored in to_user_ids and the text holds only the name; an id in the text is not a call.
    const called = { ...rows[0]!, id: 'called-row', content: '@srchu 加了 3 条', mentions_reader: true }
    const idInText = { ...rows[0]!, id: 'id-in-text-row', content: '@[srchu](user:me-1) 加了 3 条', mentions_reader: false }
    remote.messages.mockResolvedValue({ data: [idInText, called], error: null })
    await render('加了')
    expect(options().map((option) => option.dataset.id).filter((id) => id?.startsWith('m:'))).toEqual(['m:called-row', 'm:id-in-text-row'])
  })

  it('without a conversation in scope offers who and where, not the member and date filters', async () => {
    await render('')
    expect([...host.querySelectorAll<HTMLElement>('[data-testid=global-search-quick] button')].map((button) => button.dataset.quick)).toEqual(['who', 'where', 'media', 'file', 'link', 'mention', 'starred'])
  })

  it('a date alone opens that day’s first message of the conversation', async () => {
    remote.firstOfDay.mockResolvedValue({ data: [{ id: OLD, chat_id: GROUP, seq: 1 }], error: null })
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
    expect(nameRows().map(rowTitle)).toEqual(['设计组', '设计师小林'])
    await act(async () => nameRows()[0]!.click())
    expect(remote.opened).toEqual([conversationLink(OTHER)])
    expect(closed).toBe(1)
  })

  it('breaks equal name matches by the latest DM, not address book or empty chat creation order', async () => {
    publishContactSummaries([
      { id: 'old', name: '设计甲' }, { id: 'empty', name: '设计乙' }, { id: 'new', name: '设计丙' }, { id: 'exact', name: '设计' },
    ])
    publishChatSummaries([
      { id: 'created', kind: 'dm', peer_user_id: 'empty', ...unread(0), created_at: '2026-11-03T00:00:00Z' },
      { id: 'recent', kind: 'dm', peer_user_id: 'new', ...unread(0), last_message_at: '2026-11-02T00:00:00Z' },
      { id: 'earlier', kind: 'dm', peer_user_id: 'old', ...unread(0), last_message_at: '2026-11-01T00:00:00Z' },
    ])
    await render('设计', false)
    expect(nameRows().map(rowTitle)).toEqual(['设计', '设计丙', '设计甲', '设计乙'])
  })

  it('selects a name from the keyboard when the row has no scrollIntoView', async () => {
    publishContactSummaries([{ id: 'person-1', name: '设计师小林' }])
    await render('设计', false)
    const [, person] = nameRows()
    expect(rowTitle(person!)).toBe('设计师小林')
    Object.defineProperty(person!, 'scrollIntoView', { value: undefined })
    const input = host.querySelector<HTMLInputElement>('[data-testid=global-search-input]')!
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    expect(person?.getAttribute('aria-selected')).toBe('true')
  })

  it.each(['Enter', 'click'])('drops outside hits while the current group is loading, then opens its own hit by %s', async (openBy) => {
    const response = Promise.withResolvers<{ data: typeof rows; error: null }>()
    remote.turns.mockResolvedValue([])
    remote.messages.mockImplementation((_rpc, args) => args.p_chat_id === GROUP
      ? response.promise : Promise.resolve({ data: [rows[1]], error: null }))
    await act(async () => root.render(<QueryClientProvider client={replicaClient}>
      <GlobalSearch sessions desktop currentGroupId={GROUP} onClose={() => {}} onOpen={() => { closed++ }} /><SessionProbe />
    </QueryClientProvider>))
    await act(async () => updateSearchSession({ text: '回滚方案' }))
    await settle()
    const input = host.querySelector<HTMLInputElement>('[data-testid=global-search-input]')!
    const enter = () => act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    const outside = options()[0]!
    expect(outside.textContent).toContain('回滚方案.pdf')
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid=global-search-current-group]')!.click())
    expect(sessionSnapshot()?.chips).toEqual([{ kind: 'in', chatId: GROUP }])
    await enter()
    await act(async () => outside.click())
    expect(remote.opened).toEqual([])
    expect(closed).toBe(0)
    expect(outside.isConnected).toBe(false)
    expect(options()).toHaveLength(0)
    // Typing again before the first scoped answer must not bring back the global placeholder.
    await act(async () => updateSearchSession({ text: '回滚' }))
    await settle()
    expect(options()).toHaveLength(0)
    await enter()
    expect(remote.opened).toEqual([])
    await act(async () => response.resolve({ data: [rows[0]!], error: null }))
    await settle()
    expect(options()).toHaveLength(1)
    if (openBy === 'Enter') await enter()
    else await act(async () => options()[0]!.click())
    expect(remote.opened).toEqual([conversationLink(GROUP, NEW)])
    expect(closed).toBe(1)
  })

  it('only narrows to the current group on request and keeps the words and focus', async () => {
    await act(async () => root.render(<QueryClientProvider client={replicaClient}>
      <GlobalSearch sessions desktop currentGroupId={GROUP} onClose={() => {}} onOpen={() => {}} /><SessionProbe />
    </QueryClientProvider>))
    expect(host.querySelector('[data-testid=global-search-all]')?.textContent).toBe('globalSearch.facet.all')
    expect(host.querySelector('[data-testid=global-search-quick]')).not.toBeNull()
    await act(async () => updateSearchSession({ text: '设计' }))
    await settle()
    expect(sessionSnapshot()?.chips).toEqual([])
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid=global-search-current-group]')!.click())
    expect(sessionSnapshot()).toMatchObject({ text: '设计', chips: [{ kind: 'in', chatId: GROUP }] })
    expect(document.activeElement).toBe(host.querySelector('[data-testid=global-search-input]'))
    expect(host.querySelector('[data-testid=global-search-current-group]')).toBeNull()
    expect(host.querySelector('[data-testid=global-search-all]')).toBeNull()
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="globalSearch.removeChip"]')!.click())
    expect(sessionSnapshot()).toMatchObject({ text: '设计', chips: [] })
    expect(host.querySelector('[data-testid=global-search-all]')).not.toBeNull()
    expect(document.activeElement).toBe(host.querySelector('[data-testid=global-search-input]'))
  })

  it('finds a topic across groups by default and opens it from the input', async () => {
    publishChatSummaries([
      { id: GROUP, kind: 'group', first_unread: null, calls: 0, name: '当前群' },
      { id: OTHER, kind: 'topic', first_unread: null, calls: 0, name: '设计定稿' },
    ])
    await render('设计')
    expect(nameRows().map(rowTitle)).toEqual(['设计定稿'])
    expect(sessionSnapshot()?.chips).toEqual([])
    const input = host.querySelector<HTMLInputElement>('[data-testid=global-search-input]')!
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(remote.opened).toEqual([conversationLink(OTHER)])
  })

  it('a person or my agent opens their 1:1 (beside on Ctrl/Cmd), as their avatar does; someone else\'s agent, me, and one not loaded yet their card', async () => {
    publishContactSummaries([{ id: 'person-1', name: '设计师小林' }, { id: 'mine-1', name: '设计助手' }, { id: 'theirs-1', name: '设计机器人' },
      { id: 'me-1', name: '设计我自己' }, { id: 'unknown-1', name: '设计新人' }])
    publishIdentityDirectory({
      'person-1': displayIdentity('person-1', { type: 'human', display_name: '设计师小林' }),
      'me-1': displayIdentity('me-1', { type: 'human', display_name: '设计我自己' }),
      'mine-1': displayIdentity('mine-1', { type: 'agent', display_name: '设计助手', owner_user_id: 'me-1' }),
      'theirs-1': displayIdentity('theirs-1', { type: 'agent', display_name: '设计机器人', owner_user_id: 'someone-else' }),
    }, ensureIdentity)
    const openContact = vi.fn()
    window.addEventListener(UI_EVENTS.openContact, openContact)
    const row = (name: string) => nameRows().find((candidate) => rowTitle(candidate) === name)!
    try {
      await render('设计', false)
      await act(async () => row('设计师小林').click())
      await act(async () => row('设计助手').dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })))
      expect(remote.opened).toEqual([{ kind: 'sender', userId: 'person-1' }, { kind: 'sender', userId: 'mine-1', beside: true }])
      await act(async () => row('设计机器人').click())
      expect((openContact.mock.calls[0]![0] as CustomEvent).detail, 'someone else\'s agent has no 1:1 of mine').toBe('theirs-1')
      expect(remote.opened, 'its profile, no 1:1').toHaveLength(2)
      await act(async () => row('设计我自己').dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })))
      expect((openContact.mock.calls[1]![0] as CustomEvent).detail, 'I have no 1:1 with myself').toBe('me-1')
      ensureIdentity.mockClear()
      await act(async () => row('设计新人').click())
      expect((openContact.mock.calls[2]![0] as CustomEvent).detail, 'not loaded yet: no DM is assumed').toBe('unknown-1')
      expect(ensureIdentity, 'and it is asked for').toHaveBeenCalledWith(['unknown-1'])
      expect(remote.opened, 'no 1:1 tried for either').toHaveLength(2)
    } finally {
      window.removeEventListener(UI_EVENTS.openContact, openContact)
    }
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

describe('picking a sender or a conversation', () => {
  const people = [{ id: 'u2', name: '小林', type: 'human' as const }, { id: 'u1', name: '阿威', type: 'human' as const }, { id: 'a1', name: 'Codex 1', type: 'agent' as const }]
  const candidates = () => [...host.querySelectorAll<HTMLElement>('[data-testid=global-search-scope-candidates] [data-testid=global-search-name]')]
  const names = () => candidates().map(rowTitle)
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

  it('Go to and from: use the same member face size for the same person', async () => {
    publishContactSummaries([{ id: 'u2', name: '小林' }])
    try {
      await act(async () => updateSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] }))
      await render('from:小')
      expect(names()).toEqual(['小林'])
      const faceWidth = (row: Element) => row.querySelector<HTMLElement>('.gg-list-row-leading [style*=width]')!.style.width
      const candidate = faceWidth(candidates()[0]!)
      expect(candidate).toBe(`${AVATAR_PX.sm}px`)
      await act(async () => root.render(<QueryClientProvider client={replicaClient}>
        <GoTo initialText="小林" onDone={() => {}} onCommands={() => {}} />
      </QueryClientProvider>))
      await settle()
      expect(faceWidth(host.querySelector('[data-testid=go-to-row][data-id="u2"]')!)).toBe(candidate)
    } finally {
      publishContactSummaries([])
      replicaClient.removeQueries({ queryKey: ['commandPaletteSearch'] })
    }
  })

  it('typing after from: narrows the list; picking a person makes a sender chip that filters the results', async () => {
    // The database filters by sender (p_from).
    remote.messages.mockImplementation(async (_name: string, body: { p_from: string[] | null }) =>
      ({ data: rows.filter((row) => !body.p_from || body.p_from.includes(row.sender_user_id)), error: null }))
    await act(async () => updateSearchSession({ chips: [{ kind: 'in', chatId: GROUP }] }))
    await render('from:阿')
    expect(names()).toEqual(['阿威'])
    // The finder uses the member list's avatar size for its candidate rows.
    expect(candidates()[0]!.querySelector<HTMLElement>('.gg-list-row-leading [style*=width]')!.style.width).toBe(`${AVATAR_PX.sm}px`)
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

  it('names people as I do: a hit\'s sender, and from: finds them by my name or their own', async () => {
    publishIdentityDirectory({ u1: displayIdentity('u1', { display_name: '阿威' }) }, ensureIdentity)
    publishContactAliases({ u1: '老周' })
    const chips = () => [...host.querySelectorAll('button[aria-label="globalSearch.removeChip"]')].map((button) => button.previousElementSibling?.textContent)
    try {
      await render('回滚')
      // The default face keeps their own name; the words beside it are mine for them.
      const senders = options().map((option) => option.querySelector('.gg-list-row-title')?.textContent)
      expect(senders).toContain('老周')
      expect(senders.join()).not.toContain('阿威')
      await act(async () => updateSearchSession({ text: 'from:老' }))
      await settle()
      expect(names()).toEqual(['老周'])
      await act(async () => candidates()[0]!.click())
      expect(chips()).toEqual(['老周'])
      // The chip is held across openings, so it has to follow the alias: cleared, it reads their own name again.
      await act(async () => publishContactAliases({}))
      expect(chips()).toEqual(['阿威'])
      await act(async () => { publishContactAliases({ u1: '老周' }); updateSearchSession({ chips: [] }) })
      await act(async () => updateSearchSession({ text: 'from:阿威 回滚' }))
      await settle()
      expect(remote.messages).toHaveBeenLastCalledWith('message_search_as', { p_chat_id: null, p_query: '回滚', p_limit: 100, p_from: ['u1'], p_starred: false, p_kinds: null })
    } finally { publishContactAliases({}) }
  })

  it('in: lists conversations by name and picking one scopes the search to it', async () => {
    await render('in:设')
    expect(names()).toEqual(['设计组'])
    await act(async () => candidates()[0]!.click())
    await settle()
    expect(sessionSnapshot()?.chips).toEqual([{ kind: 'in', chatId: OTHER }])
  })
})
