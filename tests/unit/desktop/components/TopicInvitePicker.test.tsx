// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import type { GroupCollabSnapshot } from '@gugu/core/shared/types/chat'
import { clickElement, createReactHarness, typeInto } from '../../../support/testHarness'

// A topic's「+」 is the group's one member picker on that topic: 「本群」 first and chosen, the rest of one's people and
// agents after it. Group members go into the topic by one addressed message; someone outside joins the group first.
const ME = 'me'
const store = vi.hoisted(() => ({
  contacts: [] as ContactUser[],
  sendMessageToChat: vi.fn(async (..._args: unknown[]): Promise<string | undefined> => 'sent'),
  inviteGroupMember: vi.fn(async (_chatId: string, id: string) => ({ status: id === 'mine' ? 'joined' : 'pending' })),
  confirmInvite: vi.fn(async (..._args: unknown[]) => ({ confirmed: true })),
  addTopicMembers: vi.fn(async (..._args: unknown[]) => {}),
}))
vi.mock('@/lib/groups/inviteConfirm', () => ({ confirmInvite: store.confirmInvite }))
vi.mock('@/store/contactsContext', async (original) => ({
  ...await original<typeof import('@/store/contactsContext')>(),
  useContactsStore: () => ({ contacts: store.contacts, contactsStatus: 'ready', loadingContacts: false, refreshContacts: async () => undefined }),
}))
vi.mock('@/store/chatContext', async (original) => ({
  ...await original<typeof import('@/store/chatContext')>(),
  useChatStore: () => ({
    chats: [],
    sendMessageToChat: store.sendMessageToChat,
    identitiesById: {
      teammate: { display_name: 'Teammate', avatar: null, type: 'human' },
      'their-agent-in-group': { display_name: 'Their agent in group', avatar: null, type: 'agent', owner_user_id: 'teammate' },
      seated: { display_name: 'Seated', avatar: null, type: 'human' },
      [ME]: { display_name: 'Me', avatar: null, type: 'human' },
    },
  }),
}))
vi.mock('@/store/auth', async (original) => ({ ...await original<typeof import('@/store/auth')>(), useAuth: () => ({ user: { id: ME } }) }))
vi.mock('@/lib/chat', async (original) => ({ ...await original<typeof import('@/lib/chat')>(), chatService: { inviteGroupMember: store.inviteGroupMember, addTopicMembers: store.addTopicMembers } }))
// Every read is in: the viewer's join requests (a map) and no group bots (the two bot lists).
vi.mock('@/lib/replica', async (original) => ({
  ...await original<typeof import('@/lib/replica')>(),
  useReplica: (list: { name: string }) => ({ state: 'value', value: list.name === 'myAgentJoinRequests' ? new Map() : [] }),
}))
// No organization speaks of the group.
vi.mock('@/components/chat/useOrganizationRoom', () => ({ useOrganizationRoom: () => null }))
vi.mock('@/hooks/useMobileShell', () => ({ useMobileShell: () => false }))
vi.mock('@/session/renderer/lib/remote-sessions/session-directory', async (original) => ({
  ...await original<typeof import('@/session/renderer/lib/remote-sessions/session-directory')>(),
  usePhoneSessionDirectory: vi.fn(),
  useLiveDeviceSessions: () => ({}),
}))

const { AddGroupMembers } = await import('@/components/chat/AddGroupMembers')
const { i18n } = await import('@/i18n')
const joinsFirst = () => i18n.t('messaging:topic.joinsGroupFirst')
const { pickerModel } = await import('@/components/member-picker/memberPickerModel')

const ownAgent = (id: string) => ({ id, display_name: id, avatar: null, type: 'agent', owner_user_id: ME, bio: null, desired_status: null }) as ContactUser
const human = (id: string): ContactUser => ({ id, display_name: id, avatar: null, type: 'human' })
const snapshot: GroupCollabSnapshot = {
  humans: [ME, 'teammate', 'seated'].map((id) => ({ id, role: 'member', type: 'human', account_status: null })),
  agents: [{ id: 'their-agent-in-group', role: 'member', type: 'agent', account_status: null, listen_mode: 'active' }],
}

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  store.contacts = [ownAgent('mine'), human('friend'), human('teammate')]
  vi.clearAllMocks()
  harness = createReactHarness()
})
afterEach(() => harness.cleanup())

const row = (id: string) => vi.waitFor(() => {
  const found = document.querySelector<HTMLElement>(`[data-contact-option="${id}"]`)
  if (!found) throw new Error(`no row ${id}`)
  return found
})
const source = (key: string) => vi.waitFor(() => {
  const found = document.querySelector<HTMLElement>(`[data-picker-source="${key}"]`)
  if (!found) throw new Error(`no source ${key}; have ${[...document.querySelectorAll('[data-picker-source]')].map((el) => el.getAttribute('data-picker-source'))}`)
  return found
})
const field = () => document.querySelector<HTMLInputElement>('input[role="combobox"]')!
const confirm = () => clickElement(document.querySelector<HTMLElement>('[data-picker-confirm]')!)

it('「本群」 is a source of its own: group members who are not contacts appear only there, and never me', () => {
  const model = pickerModel({ contacts: store.contacts, currentUserId: ME, devices: [], live: {}, recentChats: new Map(), now: 0, withPeople: false,
    group: [human(ME), human('teammate'), human('outsider-in-group')] })
  expect(model.sources[0]).toMatchObject({ key: 'group', kind: 'group' })
  expect(model.sources[0].entries.map((entry) => entry.contact.id).sort()).toEqual(['outsider-in-group', 'teammate'])
  // Without the right to invite people, the group's people are still there: they are in already.
  expect(model.sourcesOf('outsider-in-group')).toEqual(['group'])
  // A contact the viewer may not invite is still a group member here.
  expect(model.people.map((entry) => entry.contact.id).sort()).toEqual(['outsider-in-group', 'teammate'])
  expect(model.sourcesOf('teammate')).toEqual(['group'])
  expect(model.sourcesOf('mine')).not.toContain('group')
  // A group's own picker has no such source.
  expect(pickerModel({ contacts: store.contacts, currentUserId: ME, devices: [], live: {}, recentChats: new Map(), now: 0 }).sources.map((s) => s.key)).not.toContain('group')
})

it('opens on 「本群」, marks who joins the group first, and seats group members and calls them by one addressed message', async () => {
  await harness.render(<AddGroupMembers chatId="group" topic={{ id: 'topic', members: new Set([ME, 'seated']) }} snapshot={snapshot} settings={null}
    canInviteHumans onClose={vi.fn()} onReload={async () => undefined} />)
  expect((await source('group')).getAttribute('aria-checked')).toBe('true')
  // Already in the topic: shown locked, and a click does not pick it.
  expect((await row('seated')).getAttribute('aria-disabled')).toBe('true')
  await clickElement(await row('seated'))
  expect(document.querySelector('[data-picker-source="group"]')?.textContent).not.toContain('✓')
  await clickElement(await row('teammate'))
  await clickElement(await row('their-agent-in-group'))

  await clickElement(await source('people'))
  expect((await row('teammate')).textContent).not.toContain(joinsFirst())
  // Someone from outside the group joins it first; one's own agent just goes in.
  for (const [id, note] of [['friend', true], ['mine', false]] as const) {
    await typeInto(field(), id)
    expect((await row(id)).textContent?.includes(joinsFirst())).toBe(note)
    await clickElement(await row(id))
  }
  await confirm()

  // Outside the group: its invitation first. Mine joins at once (add_group_agent); the contact has yet to accept.
  await vi.waitFor(() => expect(store.sendMessageToChat).toHaveBeenCalledTimes(1))
  expect(store.inviteGroupMember.mock.calls.map(([, id]) => id).sort()).toEqual(['friend', 'mine'])
  // The sandbox rule is asked once, about those joining the group.
  expect(store.confirmInvite).toHaveBeenCalledExactlyOnceWith('group', expect.arrayContaining(['friend', 'mine']), 'add')
  const [topicId, , options] = store.sendMessageToChat.mock.calls[0] as [string, string, { toUserIds: string[] }]
  expect(topicId).toBe('topic')
  expect(options.toUserIds.sort()).toEqual(['mine', 'teammate', 'their-agent-in-group'])
  expect(options.toUserIds).not.toContain('seated')
  // Seated by name before the message, so the topic's timeline says who joined.
  expect(store.addTopicMembers).toHaveBeenCalledExactlyOnceWith('topic', expect.arrayContaining(['mine', 'teammate', 'their-agent-in-group']))
  expect(store.addTopicMembers.mock.invocationCallOrder[0]).toBeLessThan(store.sendMessageToChat.mock.invocationCallOrder[0]!)
  await vi.waitFor(() => expect(document.body.textContent).toContain(i18n.t('messaging:topic.invitedToGroupFirst')))
})
