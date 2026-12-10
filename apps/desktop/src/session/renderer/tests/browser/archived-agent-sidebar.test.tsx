import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { chat, device, displayIdentity, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { openImRepository, imSelectors } from '@/lib/imRepository'
import { createMemoryLocalSyncDb } from '@/lib/localSyncDb'
import { installOwnedAgentEntry } from '@/lib/ownedAgentConversation'
import { publishDirectoryDevices, updateDeviceSessions, removeDeviceSessions } from '@renderer/lib/remote-sessions/session-directory'
import { usePhoneSessionSidebar } from '@/mobile/chat/usePhoneSessionSidebar'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { ChatListPanel } from '@/components/ChatListPanel'
import { i18n } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import '@/i18n/registerContactsCatalog'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'

vi.mock('@gugu/core/cloud/config', async original => ({ ...await original<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }))
vi.mock('@/store/devicesContext', async original => ({ ...await original<object>(), useDevicesStore: () => ({ devices: [] }) }))
vi.mock('@/hooks/useAgentDisplayStatus', async original => ({ ...await original<object>(), useAgentDisplayStatuses: () => ({}) }))
vi.mock('@/hooks/useTopics', () => ({ useTopicsOfChat: () => ({ topics: [] }) }))
await import('@renderer/lib/stores/app-state')

const owner = 'owner'
const at = '2026-12-10T02:00:00Z'
const agent = (id: string) => displayIdentity(id, { display_name: 'hi', type: 'agent', owner_user_id: owner })
const dm = (peer: string) => chat({ id: 'dm-' + peer, kind: 'dm', peer_user_id: peer, name: '', last_message_at: at, last_message_preview: null })
const home = 'test-host'
function directory(agentId: string) {
  const task = { conversationId: 'task', projectId: 'p', title: 'hi', agent: { userId: agentId } }
  const child = { ...task, conversationId: 'child', parentConversationId: 'task', agent: { userId: 'child-agent' } }
  updateDeviceSessions(home, { projects: [], sessions: [task, child] as SessionpageSessionSummary[], cached: false, loading: false, error: null })
}
// This is the phone session's actual sidebar selector, not a flag derived from the rendered list.
function PhoneAnchor() {
  const { anchor } = usePhoneSessionSidebar({ sessionId: 'task', entry: null })
  return <output hidden data-anchor={anchor?.kind === 'agent' ? anchor.chatId : ''} />
}
let ui: ReturnType<typeof createReactHarness>
let uninstall: () => void
beforeAll(async () => { await i18n.changeLanguage('zh-CN') })
afterEach(() => { ui?.cleanup(); uninstall?.(); removeDeviceSessions(home); publishDirectoryDevices([]) })

it.each([['keep', true], ['keep', false], ['remove', true], ['remove', false]] as const)('%s identity, desktop=%s: archive receipt hides its live DM, including after local restart; restore exposes only the current identity', async (mode, desktop) => {
  const adapter = createMemoryLocalSyncDb()
  let repository = await openImRepository(owner, { adapter })
  const original = agent('original')
  const other = displayIdentity('other', { type: 'agent', owner_user_id: 'someone-else', display_name: '共享助手', session_archived_at: at })
  const group = chat({ id: 'group', kind: 'group', name: '设计讨论', last_message_preview: '下一版图标放这里' })
  await repository.transaction(tx => {
    for (const p of [original, other]) { tx.putIdentity(p); tx.putChat('dm-' + p.id, { ...dm(p.id), is_pinned: mode === 'remove' && p.id === original.id }) }
    tx.putChat(group.id, group)
  })
  publishDirectoryDevices([device(home, [], { is_online: true })])
  directory(original.id)
  uninstall = installOwnedAgentEntry({ owns: id => id === 'original' || id === 'replacement', open: () => false })
  ui = createReactHarness()
  await page.viewport(desktop ? 800 : 390, 640)
  const draw = async () => {
    const state = repository.snapshot()
    ui.container.style.cssText = 'width:360px;height:600px;display:flex;flex-direction:column;background:var(--bg);color:var(--fg);'
    await renderWithAppProviders(ui, <><ChatListPanel mobile={!desktop} placement={desktop ? 'sidebar' : 'page'} /><PhoneAnchor /></>, {
      auth: { id: owner }, chat: { chats: imSelectors.chats(state), identitiesById: imSelectors.identitiesById(state), profilesById: imSelectors.profilesById(state) },
    })
  }
  const rows = () => [...ui.container.querySelectorAll<HTMLElement>('[data-chat-row]')].map(el => el.dataset.chatRow)
  const anchor = () => ui.container.querySelector('output')?.dataset.anchor
  await draw()
  expect(rows()).toContain('dm-original')
  expect(anchor()).toBe('dm-original')
  // The session directory can still contain the old session. The identity in the account repository is authoritative.
  await repository.putIdentities([{ ...original, ...(mode === 'keep' ? { session_archived_at: at } : { removed_at: at }) }])
  await draw()
  if (import.meta.env.VITE_ARCHIVE_ROW_CAPTURE) await page.screenshot({ element: ui.container,
    path: '__screenshots__/archive-row-' + import.meta.env.VITE_ARCHIVE_ROW_CAPTURE + '-' + mode + (desktop ? '-desktop' : '-phone') + '.png' })
  expect.soft(rows(), 'immediately after archive').not.toContain('dm-original')
  expect.soft(anchor(), 'phone session sidebar after archive').toBe('')
  expect(rows()).toEqual(expect.arrayContaining(['group', 'dm-other']))
  ui.cleanup(); repository.close()
  repository = await openImRepository(owner, { adapter })
  ui = createReactHarness()
  await draw()
  expect.soft(rows(), 'after restoring from the persisted account repository').not.toContain('dm-original')
  expect.soft(anchor(), 'phone session sidebar after cold start').toBe('')
  // A removed identity is terminal; restoring its task provisions a NEW agent. A retained identity is reused.
  const restored = mode === 'keep' ? original : agent('replacement')
  await repository.transaction(tx => { tx.putIdentity(restored); tx.putChat('dm-' + restored.id, dm(restored.id)) })
  directory(restored.id)
  await draw()
  expect(rows()).toContain('dm-' + restored.id)
  expect(anchor()).toBe('dm-' + restored.id)
  if (mode === 'remove') expect.soft(rows(), 'restoring a task does not resurrect its removed identity').not.toContain('dm-original')
  repository.close()
})
