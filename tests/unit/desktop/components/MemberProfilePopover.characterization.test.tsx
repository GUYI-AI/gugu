import type { ComponentProps, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import type { MemberProfileCard, MemberProfileCardModel } from '@/components/MemberProfileCard'
import { MemberProfilePopover } from '@/components/MemberProfilePopover'

const fixture = vi.hoisted(() => ({
  user: { id: 'self', bio: 'Own bio', email: 'self@example.test' },
  contacts: [] as ContactUser[],
  identities: {} as Record<string, { display_name: string }>,
  alias: vi.fn(),
  card: vi.fn<(props: ComponentProps<typeof MemberProfileCard>) => void>(),
}))

vi.mock('@/store/auth', () => ({ useAuth: () => ({ user: fixture.user }) }))
vi.mock('@/store/contactsContext', () => ({ useContactsStore: () => ({ contacts: fixture.contacts, updateContactAlias: fixture.alias }) }))
vi.mock('@/store/chatContext', () => ({ useChatStore: () => ({ identitiesById: fixture.identities }) }))
vi.mock('@/hooks/useMobileShell', () => ({ useMobileShell: () => true }))
vi.mock('@/hooks/useShownAgentName', () => ({ useShownAgentName: ({ name }: { name: string }) => name }))
vi.mock('@/components/ui/Popover', () => ({ Popover: {} }))
vi.mock('@/components/ui/Sheet', () => ({ Sheet: ({ children }: { children: ReactNode }) => children }))
vi.mock('@renderer/features/global-search/search-session', () => ({ searchInChat: vi.fn() }))
vi.mock('@/components/MemberProfileCard', () => ({ MemberProfileCard: (props: ComponentProps<typeof MemberProfileCard>) => {
  fixture.card(props)
  return null
} }))

const member: MemberProfileCardModel = {
  id: 'peer', displayName: 'Roster name', avatar: null, email: null, bio: null, type: 'human', role: 'member',
}

beforeEach(() => {
  vi.clearAllMocks()
  fixture.contacts = []
  fixture.identities = {}
})

function cardOf(profileMember: MemberProfileCardModel) {
  renderToStaticMarkup(<MemberProfilePopover profile={{ member: profileMember }} onClose={() => {}} />)
  return fixture.card.mock.lastCall![0]
}

it('uses the live display name and contact bio for a peer without taking an email from contact data', () => {
  fixture.contacts = [{ id: 'peer', display_name: 'Contact name', avatar: null, bio: 'Contact bio', email: 'peer@example.test', alias: 'Alias' }]
  fixture.identities = { peer: { display_name: 'Live name' } }

  const card = cardOf(member)

  expect(card.member).toEqual({ ...member, displayName: 'Live name', bio: 'Contact bio' })
  expect(card.aliasControls?.alias).toBe('Alias')
  card.aliasControls?.onSave('New alias')
  expect(fixture.alias).toHaveBeenCalledWith('peer', 'New alias')
})

it('fills an own profile from the signed-in user while keeping fields already on the profile', () => {
  const ownProfile = { ...member, id: 'self', bio: 'Newer profile bio' }

  expect(cardOf(ownProfile).member).toEqual({ ...ownProfile, email: 'self@example.test' })
  expect(cardOf({ ...ownProfile, bio: null }).member.bio).toBe('Own bio')
})
