import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { runInAction } from 'mobx'
import { expect, it, vi } from 'vitest'
import { displayIdentity } from '../../../../../../../tests/support/testHarness'
import { publishChatSummaries } from '@/lib/chatSummariesBridge'
import { installIdentityDirectoryBridge, publishIdentityDirectory, publishProfileDirectory } from '@/lib/identityDirectoryBridge'
import { publishSidebarPinnedAgents } from '@/lib/sidebarChatsBridge'
import { installShellIdentityBridge, publishShellIdentity } from '@/lib/shellIdentity'
import { SidebarStore } from '@renderer/features/sidebar/sidebar-store'
import { sessionAgentBindings } from '@renderer/features/sessions/stores/session-agent-bindings'
import { SidebarOneList } from '@renderer/features/sidebar/sidebar-one-list'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'

const state = vi.hoisted(() => ({ store: null as SidebarStore | null }))
vi.mock('@renderer/lib/stores/app-state', () => ({
  appState: { navigation: { currentViewId: 'session', viewParamsStore: { session: {} } } },
  sidebarStore: new Proxy({}, {
    get(_, key) {
      const store = state.store
      if (!store) return
      const value = Reflect.get(store, key)
      return typeof value === 'function' ? value.bind(store) : value
    },
  }),
}))
vi.mock('@renderer/lib/stores/app-state-ref', async () => ({ ...await import('@renderer/lib/stores/app-state'), bindAppState: () => {} }))
// The chat list draws the tasks it is handed (ChatListPanel, its own tests); here each stands as a bare row.
vi.mock('@renderer/features/sidebar/sidebar-chats-section', async () => {
  const { useSidebarTasks } = await import('@/lib/sidebarChatsBridge')
  return { SidebarChatsSection: () => <>{useSidebarTasks().map((task) => <button key={task.sessionId} data-task-row={task.sessionId} onClick={() => task.open(false)} />)}</> }
})
vi.mock('@renderer/features/sidebar/sidebar-session-item', () => ({ openSidebarSession: vi.fn() }))
vi.mock('@/components/session-watch/StatusGlyph', () => ({ SessionAvatar: () => null }))

it('drops the row of an agent of mine the moment it is removed or archived, and brings it back when it is restored', async () => {
  const at = '2026-01-02T00:00:00Z'
  const task = (id: string) => ({
    conversationId: id, title: id, projectId: 'home', harness: 'codex' as const, runtime: 'acp' as const,
    agentStatus: null, supported: true, lastInteractedAt: at, parentConversationId: null, bornInChatId: null, agent: { userId: id },
  })
  // `removed` and `archived` are not in the cache, as after a reload; `unreadable` never arrives.
  const sessions = [task('live'), task('removed'), task('archived'), task('unreadable')]
  const store = new SidebarStore({ projects: new Map([['home', { id: 'home' }]]) } as never)
  store.machines = {
    machineOf: () => 'mine', label: () => 'desktop', homeDir: () => '/home',
    sessionsOf: () => ({ sessions, live: false }), session: (_, id) => sessions.find(s => s.conversationId === id) ?? null,
  }
  state.store = store
  runInAction(() => { sessionAgentBindings.isLoaded = true })
  installIdentityDirectoryBridge()
  installShellIdentityBridge()
  publishShellIdentity({ ownerId: 'me', ownerName: 'Me', ownerAvatar: null, retiredAssistant: null, retiredAssistantState: 'none', retiredAssistantChatId: null })
  const mine = (id: string, extra: object = {}) => displayIdentity(id, { type: 'agent', owner_user_id: 'me', display_name: id, ...extra })
  const profile = (id: string, extra: object = {}) => ({ id, session_archived_at: null, ...extra }) as never
  const ensure = vi.fn<(ids: readonly string[]) => void>()
  publishIdentityDirectory({ live: mine('live') }, ensure)
  publishProfileDirectory({ live: profile('live') })
  publishChatSummaries([{ id: 'now', kind: 'group', first_unread: null, calls: 0, last_message_at: '2026-02-01T00:00:00Z' }])
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const rows = () => Array.from(host.querySelectorAll<HTMLElement>('[data-task-row]'), el => el.dataset.taskRow).sort()
  try {
    await act(async () => root.render(<SessionLocalizationProvider><SidebarOneList /></SessionLocalizationProvider>))
    // Until they are read they are drawn as before.
    expect(rows()).toEqual(['archived', 'live', 'removed', 'unreadable'])
    const identities = (removed: string | null) => ({ live: mine('live'), removed: mine('removed', { removed_at: removed }), archived: mine('archived') })
    const profiles = (archived: string | null) => ({ live: profile('live'), removed: profile('removed'), archived: profile('archived', { session_archived_at: archived }) })
    await act(async () => { publishIdentityDirectory(identities(at), ensure); publishProfileDirectory(profiles(at)) })
    expect(rows()).toEqual(['live', 'unreadable'])
    // One read for all of them; the one that could not be read is not asked for again.
    expect(ensure.mock.calls.map(([ids]) => [...ids].sort())).toEqual([['archived', 'removed', 'unreadable']])
    await act(async () => publishSidebarPinnedAgents([{ sessionId: 'removed', projectId: 'home', agentUserId: 'removed' } as never]))
    expect(host.querySelector('[data-sidebar-one-list-pinned]')).toBeNull()
    await act(async () => publishSidebarPinnedAgents([]))
    await act(async () => { publishIdentityDirectory(identities(null), ensure); publishProfileDirectory(profiles(null)) })
    expect(rows()).toEqual(['archived', 'live', 'removed', 'unreadable'])
  } finally {
    await act(async () => { publishSidebarPinnedAgents([]); publishChatSummaries([]) })
    root.unmount()
    host.remove()
  }
})
