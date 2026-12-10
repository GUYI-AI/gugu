// @vitest-environment jsdom
// A person is two cells (@@@identity-cell, @@@profile-cell). My agent's full row goes through the real repository and the real
// ContactsProvider: the contact has both cells, so it stands under its machine and its settings write back what it holds; until its
// profile is held nothing of it is said, and nothing can be written.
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
vi.mock('../../../../apps/desktop/src/hooks/useAgentDisplayStatus', () => import('../../../support/agentDisplayStatusTestDouble'))
vi.mock('../../../../apps/desktop/src/lib/retiredAssistant', async (original) => ({ ...(await original<object>()),
  retiredAssistant: { fetch: async () => ({ agentId: null, provisionDeviceId: null }), refresh: async () => {} } }))

import { clickElement, createNode, createReactHarness, device, renderWithAppProviders, typeInto } from '../../../support/testHarness'
import { queryClient } from '../../../../apps/desktop/src/lib/replica'
import { imSelectors, openImRepository, provideImRepositoryOpener, type AccountImRepository } from '../../../../apps/desktop/src/lib/imRepository'
import { createMemoryLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'
import { ContactsProvider } from '../../../../apps/desktop/src/store/contacts'
import { useContactsStore } from '../../../../apps/desktop/src/store/contactsContext'
import { partitionContactsByDevice } from '../../../../apps/desktop/src/components/contacts/contactsByDevice'
import { AgentSettingsModal } from '../../../../apps/desktop/src/components/agentsettings/AgentSettingsModal'
import { ContactDetail } from '../../../../apps/desktop/src/components/contacts/ContactDetail'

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
async function withMyAgent(draw: (contacts: Contacts) => ReactNode, profileHeld = true) {
  const Surface = () => { const { contacts } = useContactsStore(); return contacts.length ? draw(contacts) : null }
  const snapshot = repository.snapshot()
  await renderWithAppProviders(harness, createNode(ContactsProvider, { active: true }, createNode(Surface)), { auth: { id: 'user-1' }, chat: {
    identitiesById: imSelectors.identitiesById(snapshot), profilesById: profileHeld ? imSelectors.profilesById(snapshot) : {},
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

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
const settings = (initialTab?: 'profile' | 'share-act') => ([agent]: Contacts) => createNode(AgentSettingsModal, { agent: agent!, initialTab, onClose: () => {} })
const $ = (selector: string) => document.body.querySelector<HTMLElement>(selector)
const button = (label: string) => [...document.body.querySelectorAll<HTMLElement>('button')].find(one => one.textContent === label)
const writes = () => [...service.updateOwnedAgentProfile.mock.calls, ...service.setAgentPublic.mock.calls, ...service.setAgentDesiredStatus.mock.calls]

it('saving only a new name sends the bio it had', async () => {
  await withMyAgent(settings())
  await typeInto($('.gg-agent-profile input:not([type=file]):not([readonly])') as HTMLInputElement, 'Renamed')
  await clickElement($('.gg-as-profile-save')!)
  await settle()
  expect(writes()).toEqual([['agent-1', { display_name: 'Renamed', bio: 'my bio' }]])
})

it('a paused agent shows paused, and its switch resumes it', async () => {
  await withMyAgent(settings())
  await clickElement($('[data-testid="agent-profile-pause"] [role=switch]')!)
  await settle()
  expect(writes()).toEqual([['agent-1', 'online']])
})

it('a public agent can be made private again', async () => {
  await withMyAgent(settings('share-act'))
  await clickElement(button('对外分享')!)
  await clickElement(button('关闭对外分享') ?? button('开启对外分享')!)
  await settle()
  expect(writes()).toEqual([['agent-1', false]])
})

it('until the profile is held the settings draw no form and write nothing; then the form starts from the server\'s value', async () => {
  await withMyAgent(settings(), false)
  expect($('[data-testid="agent-settings-modal"]')).not.toBeNull()
  expect($('.gg-agent-profile, [data-testid="agent-profile-pause"], .gg-as-profile-save, textarea')).toBeNull()
  await withMyAgent(settings())
  expect(($('textarea') as HTMLTextAreaElement).value).toBe('my bio')
  expect($('[data-testid="agent-profile-pause"] [role=switch]')!.getAttribute('aria-checked')).toBe('true')
  expect(writes()).toEqual([])
})

it('the detail page offers the two switches only once the profile is held, and each then writes the opposite of what it is', async () => {
  const detail = ([agent]: Contacts) => createNode(ContactDetail, { contact: agent!, humanContacts: [], sentRequestIds: new Set<string>(), requestingAgentId: null, groupChats: [],
    onRequestAgent: async () => {}, onSetAgentPublic: service.setAgentPublic as never, onSetAgentDesiredStatus: service.setAgentDesiredStatus as never })
  await withMyAgent(detail, false)
  const labels = ['设为公开', '设为非公开', '设为在线', '设为离线']
  expect(labels.filter(label => button(label))).toEqual([])
  for (const words of ['my bio', '公开状态', '上线意图', '未配置']) expect(document.body.textContent).not.toContain(words)
  await withMyAgent(detail)
  await clickElement(button('设为非公开')!)
  await settle()
  await clickElement(button('设为在线')!)
  await settle()
  expect(writes()).toEqual([['agent-1', false], ['agent-1', 'online']])
})
