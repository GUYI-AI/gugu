// @vitest-environment jsdom
/**
 * The same person signs in again after their session ended without a sign-out (expired, revoked): the contact lists
 * read before are kept for the account, while the app's chat store is mounted afresh and has not read the identity
 * library yet. Drawn by the app's own two providers.
 */
import { act, createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { freshLink } from '../../../support/freshLink'
import { createReactHarness, renderWithAppProviders } from '../../../support/testHarness'
import { resetBackend, wait } from '../lib/sync/account'

const disk = vi.hoisted(() => ({ adapter: null as unknown }))
const person = vi.hoisted(() => (id: string, type: 'human' | 'agent') => ({ id, type, display_name: id, avatar: null, owner_user_id: type === 'agent' ? 'me' : null }))
vi.mock('../../../../apps/desktop/src/lib/supabase', async () => (await import('../lib/sync/account')).supabaseMock())
vi.mock('../../../../apps/desktop/src/lib/readWriter', async (original) => ({
  ...await original<typeof import('../../../../apps/desktop/src/lib/readWriter')>(), writeRead: (await import('../lib/sync/account')).writeRead,
}))
vi.mock('../../../../apps/desktop/src/lib/archiveOwnedAgent', () => ({}))
vi.mock('../../../../apps/desktop/src/lib/contacts', () => ({ contactsService: {
  getFriendIds: async () => ['ann'], getContactAliases: async () => ({}), getPendingRequests: async () => [], getDecidedRequests: async () => [],
} }))
vi.mock('../../../../apps/desktop/src/lib/groupInvitations', async (original) => ({ ...await original<object>(), listGroupInvitations: async () => [] }))
vi.mock('../../../../apps/desktop/src/lib/groupJoinRequests', async (original) => ({ ...await original<object>(), listManagedGroupJoinRequests: async () => [] }))
vi.mock('../../../../apps/desktop/src/lib/identityReadAdapter', async (original) => ({
  ...await original<object>(), readDisplayIdentities: async () => [person('ann', 'human')], readOwnedDisplayIdentities: async () => [person('bot', 'agent')],
}))
vi.mock('../../../../apps/desktop/src/lib/agentPresenceStore', async (original) => ({
  ...await original<typeof import('../../../../apps/desktop/src/lib/agentPresenceStore')>(),
  subscribeAgentPresenceRosters: () => () => undefined, subscribeAgentPresenceChanges: () => () => undefined,
}))
vi.mock('../../../../apps/desktop/src/lib/imRepository', async (original) => {
  const actual = await original<typeof import('../../../../apps/desktop/src/lib/imRepository')>()
  return { ...actual, openImRepository: (userId: string) => actual.openImRepository(userId, { adapter: disk.adapter as never }) }
})

const { publishRendererSession } = await import('../../../../apps/desktop/src/lib/sessionPublication')
const { createMemoryLocalSyncDb } = await import('../../../../apps/desktop/src/lib/localSyncDb')
const { queryClient } = await import('../../../../apps/desktop/src/lib/replica')
const { ChatProvider } = await import('../../../../apps/desktop/src/store/chat')
const { ContactsProvider } = await import('../../../../apps/desktop/src/store/contacts')
const { useContactsStore } = await import('../../../../apps/desktop/src/store/contactsContext')
const { useReadContacts } = await import('../../../../apps/desktop/src/hooks/useReadContacts')

let harness: ReturnType<typeof createReactHarness>
let said: string[] = []
function Picker() {
  useReadContacts()
  const { contacts, contactsStatus } = useContactsStore()
  said.push(`${contactsStatus}:${contacts.map(contact => contact.display_name).sort().join()}`)
  return null
}
const session = { access_token: 't1', user: { id: 'me' }, expires_at: Math.floor(Date.now() / 1_000) + 360_000 } as never
const app = () => renderWithAppProviders(harness, createElement(ChatProvider, null, createElement(ContactsProvider, null, createElement(Picker))), { auth: { id: 'me' } })
// Drawn without `renderWithAppProviders`: for no user that publishes SIGNED_OUT, which forgets what was read.
const signInPage = () => harness.render(createElement('div'))
const settled = () => act(async () => { await wait(5_000) })

beforeEach(() => {
  resetBackend(); freshLink(); said = []
  disk.adapter = createMemoryLocalSyncDb()
  publishRendererSession('SIGNED_IN', session)
  harness = createReactHarness()
})
afterEach(async () => { harness.cleanup(); queryClient.clear(); await wait(2_000); vi.useRealTimers() })

it('signed in again after a session ended without a sign-out: loading until the names are read, then the same list', async () => {
  await app()
  await settled()
  expect(said.at(-1)).toBe('ready:ann,bot')

  // The server ended the session (no SIGNED_OUT): the app shows the sign-in page.
  await act(async () => { publishRendererSession('TOKEN_REFRESHED', null) })
  await signInPage()
  said = []
  await act(async () => { publishRendererSession('SIGNED_IN', session) })
  await app()
  await settled()

  expect(said[0]).toBe('loading:')
  expect(said.at(-1)).toBe('ready:ann,bot')
  expect(said).not.toContain('ready:')
})
