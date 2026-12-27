// @vitest-environment jsdom
// @@@picker-engine-search: while the search box has text every candidate agent is looked at, so a search by engine finds
// an agent never drawn on screen. Its presence goes through the one presence window (@@@presence-fresh): only the cells
// not fresh are read, 200 to a request.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { contactWithProfile, createReactHarness, typeInto } from '../../../support/testHarness'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', async (original) => ({
  ...await original<typeof import('@/lib/supabase')>(),
  dataClient: { schema: () => ({ rpc }) },
}))
// Engine search is the shell's own: no organization members in the list.
vi.mock('@gugu/edition/renderer', () => import('../../../../apps/desktop/edition/renderer'))
vi.mock('@/platform/desktopIpc', () => ({ desktopIpc: () => undefined }))
const readings = vi.hoisted(() => ({ contacts: [] as ContactUser[] }))
vi.mock('@/store/contactsContext', async (original) => ({
  ...await original<typeof import('@/store/contactsContext')>(),
  useContactsStore: () => ({ contacts: readings.contacts, contactsStatus: 'ready', loadingContacts: false, refreshContacts: async () => undefined }),
}))
vi.mock('@/lib/archiveOwnedAgent', () => ({}))
vi.mock('@/hooks/useMobileShell', () => ({ useMobileShell: () => false }))
vi.mock('@/store/auth', () => ({ useAuth: () => ({ user: { id: 'me' } }) }))
// jsdom draws every row; the rows' own presence readers are left out, so the 10 'on screen' below are the only rows looking.
vi.mock('@/hooks/useAgentDisplayStatus', () => import('../../../support/agentDisplayStatusTestDouble'))
vi.mock('@/components/AgentHarnessIdentity', () => ({ AgentHarnessIcon: () => null }))
vi.mock('@/session/renderer/lib/remote-sessions/session-directory', async (original) => ({
  ...await original<typeof import('@/session/renderer/lib/remote-sessions/session-directory')>(),
  usePhoneSessionDirectory: vi.fn(),
  useLiveDeviceSessions: () => ({}),
}))

const { MemberPicker } = await import('@/components/member-picker/MemberPicker')
const { setPresenceBusContext, subscribeAgentPresence, AGENT_PRESENCE_EVENT_WINDOW_MS } = await import('@/lib/agentPresenceStore')

const agents = Array.from({ length: 300 }, (_, index) => contactWithProfile({
  id: `agent-${String(index).padStart(3, '0')}`, display_name: `Helper ${index}`, type: 'agent', owner_user_id: 'me',
}))
// The one agent that runs Codex is the last: never drawn before the search.
const engineOf = (id: string) => (id === 'agent-299' ? 'codex' : 'claude-code')
const asked = () => rpc.mock.calls.map(([, args]) => (args as { p_agent_user_ids: string[] }).p_agent_user_ids)
const windowPasses = () => new Promise(resolve => setTimeout(resolve, AGENT_PRESENCE_EVENT_WINDOW_MS + 50))

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  readings.contacts = agents
  setPresenceBusContext({ currentUserId: 'me' })
  rpc.mockReset().mockImplementation(async (_name: string, { p_agent_user_ids }: { p_agent_user_ids: string[] }) => ({
    data: { results: Object.fromEntries(p_agent_user_ids.map(id => [id, { status: 'presence', presence: {
      agent_user_id: id, account_status: 'active', updated_at: '2026-12-09T00:00:00Z', desired_status: 'online', device_status: 'online', agent_type: engineOf(id),
    } }])) },
    error: null,
  }))
  harness = createReactHarness()
})
afterEach(() => { harness.cleanup(); setPresenceBusContext({ currentUserId: null }) })

it('300 candidates, 10 on screen: typing reads the 290 not fresh in one window (200 + 90); more typing reads nothing; an undrawn agent is found by engine', async () => {
  await harness.render(<MemberPicker title="Members" confirmLabel={(count: number) => `Confirm ${count}`} onClose={vi.fn()} onConfirm={vi.fn(async () => [])} />)
  // 10 rows on screen look at their agents (as a drawn row does through useAgentDisplayStatus): read, so fresh.
  const onScreen = agents.slice(0, 10).map(agent => subscribeAgentPresence(agent.id, () => undefined))
  await windowPasses()
  expect(asked()).toEqual([agents.slice(0, 10).map(agent => agent.id)])
  const drawn = asked().flat()
  rpc.mockClear()

  const search = harness.container.querySelector<HTMLInputElement>('input[role="combobox"]')!
  await typeInto(search, 'C')
  await windowPasses()
  expect(asked().map(ids => ids.length), 'the 10 on screen are fresh: 290 read, split by the 200 limit').toEqual([200, 90])
  expect(asked().flat().some(id => drawn.includes(id))).toBe(false)

  rpc.mockClear()
  await typeInto(search, 'Codex')
  await windowPasses()
  expect(rpc, 'every candidate is fresh: typing on reads nothing').not.toHaveBeenCalled()
  await vi.waitFor(() => expect(harness.container.querySelector('[data-contact-option="agent-299"]')).not.toBeNull())
  for (const off of onScreen) off()
})
