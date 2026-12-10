// @vitest-environment jsdom
// A person is two cells (@@@identity-cell, @@@profile-cell). My agent's full row goes through the real repository and the real
// ContactsProvider: the contact has both cells, so it stands under its machine.
import { act, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const row = vi.hoisted(() => ({
  id: 'agent-1', gugu_number: 7, display_name: 'My agent', avatar: null, bio: 'my bio', type: 'agent', owner_user_id: 'user-1', agent_public: true,
  desired_status: 'offline', removed_at: null, session_archived_at: null, session_lifecycle_revision: 0, device_id: 'mac-1', category: null,
  is_official: null, local_path: '/p', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' }))
const service = vi.hoisted(() => ({
  getContacts: vi.fn(async () => [{ ...row, local_path: null, alias: null, project_path: '/p' }]), getContactGroups: vi.fn(async () => []),
  getReceivedRequests: vi.fn(async () => []), getSentRequests: vi.fn(async () => []), readAgentFailureAutoReply: vi.fn(async () => false),
  updateOwnedAgentProfile: vi.fn(async (_id: string, fields: object) => ({ ...row, ...fields })),
  setAgentPublic: vi.fn(async (_id: string, agent_public: boolean) => ({ ...row, agent_public })),
  setAgentDesiredStatus: vi.fn(async (_id: string, desired_status: string) => ({ ...row, desired_status })),
}))
// The server's side of the contacts: what is asked of it is what these tests read.
vi.mock('../../../../apps/desktop/src/lib/contacts', () => ({ contactsService: service }))
vi.mock('../../../../apps/desktop/src/lib/archiveOwnedAgent', async (original) => ({ ...(await original<object>()), renameOwnedAgent: async () => null }))
vi.mock('../../../../apps/desktop/src/lib/groupInvitations', async (original) => ({ ...(await original<object>()), listGroupInvitations: async () => [] }))
vi.mock('../../../../apps/desktop/src/lib/groupJoinRequests', async (original) => ({ ...(await original<object>()), listManagedGroupJoinRequests: async () => [] }))
vi.mock('../../../../apps/desktop/src/lib/retiredAssistant', async (original) => ({ ...(await original<object>()),
  retiredAssistant: { fetch: async () => ({ agentId: null, provisionDeviceId: null }), refresh: async () => {} } }))

import { createNode, createReactHarness, device, renderWithAppProviders } from '../../../support/testHarness'
import { queryClient } from '../../../../apps/desktop/src/lib/replica'
import { imSelectors, openImRepository, provideImRepositoryOpener, type AccountImRepository } from '../../../../apps/desktop/src/lib/imRepository'
import { createMemoryLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'
import { ContactsProvider } from '../../../../apps/desktop/src/store/contacts'
import { useContactsStore } from '../../../../apps/desktop/src/store/contactsContext'
import { partitionContactsByDevice } from '../../../../apps/desktop/src/components/contacts/contactsByDevice'

let harness: ReturnType<typeof createReactHarness>
let repository: AccountImRepository
let withdraw: () => void
beforeEach(async () => {
  queryClient.clear()
  for (const call of Object.values(service)) call.mockClear()
  repository = await openImRepository('user-1', { adapter: createMemoryLocalSyncDb() })
  withdraw = provideImRepositoryOpener('user-1', { open: async () => repository, now: () => repository })
  await repository.putIdentities([{ ...row, local_path: null }])
  harness = createReactHarness()
})
afterEach(() => { harness.cleanup(); withdraw(); repository.close() })

type Contacts = ReturnType<typeof useContactsStore>['contacts']
async function withMyAgent(draw: (contacts: Contacts) => ReactNode) {
  const Surface = () => { const { contacts } = useContactsStore(); return contacts.length ? draw(contacts) : null }
  const snapshot = repository.snapshot()
  await renderWithAppProviders(harness, createNode(ContactsProvider, { active: true }, createNode(Surface)), { auth: { id: 'user-1' }, chat: {
    identitiesById: imSelectors.identitiesById(snapshot), profilesById: imSelectors.profilesById(snapshot),
    getImRepository: async () => repository, refreshChats: vi.fn(async () => undefined) as never } })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
}

it('keeps its machine, visibility, pause and bio, and stands under its machine', async () => {
  let contacts: Contacts = []
  await withMyAgent((held) => { contacts = held; return null })
  expect(contacts[0]).toMatchObject({ display_name: 'My agent', device_id: 'mac-1', agent_public: true, desired_status: 'offline', bio: 'my bio' })
  // Its project is the contacts read's own answer, not the profile cell's column (a read by id brings that one empty).
  expect(contacts[0]!.project_path).toBe('/p')
  const { sections } = partitionContactsByDevice(contacts, [], {}, [device('mac-1', [])], 'user-1')
  expect(sections.find((section) => section.agents.length > 0)?.deviceLabel).toBe('mac-1')
})
