// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { followRendererSession } from '@/lib/replica'
import { createReactHarness } from '../../../../../tests/support/testHarness'

// A team account picks from its address book and from the team directory: colleagues need no friendship.
const state = vi.hoisted(() => ({ team: true, contacts: [] as ContactUser[] }))
const directory = vi.hoisted(() => vi.fn())
vi.mock('../../ui/context', () => ({ useTeamAccount: () => state.team }))
vi.mock('../../ui/runtime', () => ({ teamApi: { directory } }))
vi.mock('@/store/auth', async (original) => ({
  ...await original<typeof import('@/store/auth')>(),
  useAuth: () => ({ user: { id: 'self' } }),
}))
vi.mock('@/store/contactsContext', async (original) => ({
  ...await original<typeof import('@/store/contactsContext')>(),
  useContactsStore: () => ({ contacts: state.contacts, contactsStatus: 'ready', loadingContacts: false, refreshContacts: async () => undefined }),
}))
// The picker's other account reads are not this test's subject.
vi.mock('@/hooks/useReadContacts', () => ({ useReadContacts: () => {} }))
vi.mock('@/hooks/useCloudComputerName', () => ({ useDisplayDevices: (devices: unknown) => devices }))
vi.mock('@/components/chat/useGroupBots', async (original) => ({ ...await original<typeof import('@/components/chat/useGroupBots')>(), myBotList: {} }))
vi.mock('@/lib/retiredAssistant', () => ({ useRetiredAssistantId: () => null }))
vi.mock('@/lib/replica', async (original) => {
  const replica = await original<typeof import('@/lib/replica')>()
  return { ...replica, useReplica: ((model, args, options) => model.name ? replica.useReplica(model, args, options) : { state: 'unknown' }) as typeof replica.useReplica }
})
vi.mock('@/hooks/useMobileShell', () => ({ useMobileShell: () => false }))
vi.mock('@/session/renderer/lib/remote-sessions/session-directory', async (original) => ({
  ...await original<typeof import('@/session/renderer/lib/remote-sessions/session-directory')>(),
  usePhoneSessionDirectory: vi.fn(),
  useLiveDeviceSessions: () => ({}),
}))

const { MemberPicker } = await import('@/components/member-picker/MemberPicker')
const person = (identity_id: string, name: string) => ({ identity_id, name, avatar: null, role: 'member' as const })
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-contact-option]')].map((row) => row.dataset.contactOption).sort()

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  harness = createReactHarness()
  followRendererSession('SIGNED_IN', 'self')
  state.contacts = [{ id: 'friend', display_name: 'Friend', avatar: null, type: 'human' }]
  directory.mockReset().mockImplementation(async ({ cursor }: { cursor?: string }) => cursor
    ? { members: [person('second-page', 'Second page')], next_cursor: null }
    : { members: [person('self', 'Me'), person('friend', 'Friend'), person('colleague', 'Colleague')], next_cursor: 'more' })
})
afterEach(() => { harness.cleanup(); followRendererSession('SIGNED_OUT', null) })
const tagged = () => [...document.querySelectorAll<HTMLElement>('[data-organization-tag]')].map((tag) => tag.closest<HTMLElement>('[data-contact-option]')!.dataset.contactOption).sort()
const renderPicker = () => harness.render(<MemberPicker title="Members" confirmLabel={() => 'Confirm'} onClose={vi.fn()} onConfirm={vi.fn()} />)

it('offers every teammate on every directory page once, without oneself', async () => {
  state.team = true
  await renderPicker()
  await vi.waitFor(() => expect(rows()).toEqual(['colleague', 'friend', 'second-page']))
})

it('marks every teammate, a friend among them, and no one else', async () => {
  state.team = true
  state.contacts = [...state.contacts, { id: 'outsider', display_name: 'Outsider', avatar: null, type: 'human' }]
  await renderPicker()
  await vi.waitFor(() => expect(tagged()).toEqual(['colleague', 'friend', 'second-page']))
  expect(rows()).toContain('outsider')
})

it('does not read a team directory for a personal account', async () => {
  state.team = false
  await renderPicker()
  await vi.waitFor(() => expect(rows()).toEqual(['friend']))
  expect(directory).not.toHaveBeenCalled()
})
