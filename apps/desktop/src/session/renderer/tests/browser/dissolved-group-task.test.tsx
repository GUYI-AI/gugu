import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { runInAction } from 'mobx'
import { expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { displayIdentity } from '../../../../../../../tests/support/testHarness'
import { noteGroupArchived, forgetArchivedGroups } from '@/lib/archivedGroupsRead'
import { publishChatSummaries } from '@/lib/chatSummariesBridge'
import { installIdentityDirectoryBridge, publishIdentityDirectory, publishProfileDirectory } from '@/lib/identityDirectoryBridge'
import { installShellIdentityBridge, publishShellIdentity } from '@/lib/shellIdentity'
import { writeThemePreference, readThemePreference } from '@renderer/lib/theme/host-theme'
import { SidebarStore } from '@renderer/features/sidebar/sidebar-store'
import { sessionAgentBindings } from '@renderer/features/sessions/stores/session-agent-bindings'
import { SidebarOneList } from '@renderer/features/sidebar/sidebar-one-list'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import '@/styles/tokens.css'
import '@renderer/index.css'

const state = vi.hoisted(() => ({ store: null as SidebarStore | null, open: vi.fn() }))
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
vi.mock('@renderer/features/sidebar/sidebar-session-item', () => ({ openSidebarSession: state.open }))
vi.mock('@/components/session-watch/StatusGlyph', async () => {
  const { Avatar } = await import('@/components/Avatar')
  return { SessionAvatar: ({ sessionId }: { sessionId: string }) => <Avatar name={sessionId} seed={sessionId} isAgent size={40} /> }
})

it('only a confirmed dissolution brings my live top-level agent without a DM back to the one list', async () => {
  const at = '2026-01-02T00:00:00Z'
  const task = (id: string, bornInChatId: string | null = 'group', parentConversationId: string | null = null) => ({
    conversationId: id, title: id, projectId: 'home', harness: 'codex' as const, runtime: 'acp' as const,
    agentStatus: null, supported: true, lastInteractedAt: at, parentConversationId, bornInChatId, agent: { userId: id },
  })
  const sessions = [task('A', null), task('B'), task('child', 'group', 'B'), task('unread', 'other'), task('foreign'), task('missing'), task('archived'), task('removed')]
  const store = new SidebarStore({ projects: new Map([['home', { id: 'home' }]]) } as never)
  store.machines = {
    machineOf: () => 'mine', label: () => 'desktop', homeDir: () => '/home',
    sessionsOf: () => ({ sessions, live: true }), session: (_, id) => sessions.find(s => s.conversationId === id) ?? null,
  }
  state.store = store
  runInAction(() => { sessionAgentBindings.isLoaded = true })
  installIdentityDirectoryBridge()
  installShellIdentityBridge()
  publishShellIdentity({ ownerId: 'me', ownerName: 'Me', ownerAvatar: null, retiredAssistant: null, retiredAssistantState: 'none', retiredAssistantChatId: null })
  const mine = (id: string) => displayIdentity(id, { type: 'agent', owner_user_id: 'me', display_name: id })
  publishIdentityDirectory({
    A: mine('A'), B: mine('B'), child: mine('child'), unread: mine('unread'), foreign: { ...mine('foreign'), owner_user_id: 'someone-else' },
    archived: mine('archived'), removed: { ...mine('removed'), removed_at: at },
  }, null)
  // Whether an agent's session is archived is its profile's (session_archived_at), not its identity's.
  publishProfileDirectory({ archived: { id: 'archived', session_archived_at: at } as never })
  const latest = { id: 'now', kind: 'group', first_unread: null, calls: 0, last_message_at: '2026-02-01T00:00:00Z' }
  publishChatSummaries([latest])
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const rows = () => Array.from(host.querySelectorAll<HTMLElement>('[data-task-row]'), el => el.dataset.taskRow)
  const previous = readThemePreference()
  const scale = document.documentElement.style.getPropertyValue('--text-scale')
  try {
    await act(async () => root.render(<SessionLocalizationProvider><SidebarOneList /></SessionLocalizationProvider>))
    expect(rows()).toEqual(['A'])
    await act(async () => noteGroupArchived('group', true))
    const phase = import.meta.env.VITE_Q_CAPTURE
    if (phase) for (const width of [375, 1440]) for (const theme of ['light', 'dark'] as const) {
      await act(async () => {
        await page.viewport(width, 260)
        writeThemePreference(theme)
      })
      document.documentElement.style.setProperty('--text-scale', width === 375 ? '1.25' : '1')
      host.className = 'gugu-skin em' + theme
      host.style.cssText = 'background:var(--bg);color:var(--fg);padding:16px 8px;width:' + (width === 375 ? 375 : 304) + 'px;height:260px'
      await document.fonts.ready
      await page.screenshot({ path: '__screenshots__/Q800-' + phase + '-' + width + '-' + theme + '.png', animations: 'disabled' })
    }
    expect(rows().sort()).toEqual(['A', 'B'])
    await act(async () => host.querySelector<HTMLElement>('[data-task-row="B"]')!.click())
    expect(state.open).toHaveBeenCalledWith('home', 'B', false)
    await act(async () => publishChatSummaries([latest, { ...latest, id: 'dm-B', kind: 'dm', peer_user_id: 'B' }]))
    expect(rows()).toEqual(['A'])
    await act(async () => publishChatSummaries([latest]))
    expect(rows().sort()).toEqual(['A', 'B'])
    await act(async () => forgetArchivedGroups())
    expect(rows()).toEqual(['A'])
  } finally {
    await act(async () => root.unmount())
    host.remove()
    forgetArchivedGroups()
    publishChatSummaries([])
    publishIdentityDirectory(null, null)
    publishProfileDirectory(null)
    runInAction(() => { sessionAgentBindings.isLoaded = false })
    writeThemePreference(previous)
    document.documentElement.style.setProperty('--text-scale', scale)
  }
})
