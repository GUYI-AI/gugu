// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { groupFileLink } from '@gugu/core/shared/ui/guguLink'
import type { MentionItem } from '@gugu/session-ui/react/components'
import { useGroupMentionProvider } from '@/components/chat/useGroupMentionProvider'
import { MENTION_ALL_USER_ID } from '@/lib/mention'
import { contactsService } from '@/lib/contacts'
import { followRendererSession, queryClient } from '@/lib/replica'
import { holdContacts } from '../../../support/testHarness'

const io = vi.hoisted(() => ({
  resolveSession: vi.fn<(id: string) => Promise<MentionItem | null>>(),
  creationTools: new Map(),
  store: { chats: [{ id: 'topic', avatar: null, source_chat_id: 'group' }], identitiesById: {} },
}))

vi.mock('@/store/chatContext', () => ({
  useChatStoreSelect: (pick: (store: typeof io.store) => unknown) => pick(io.store),
}))
vi.mock('@/hooks/useAgentActivityMs', () => ({
  useAgentActivityMs: () => () => 0,
}) satisfies Pick<typeof import('@/hooks/useAgentActivityMs'), 'useAgentActivityMs'>)
vi.mock('@renderer/lib/chat/use-session-agent-creation-tools', () => ({
  useSessionAgentCreationTools: () => ({ byEngine: io.creationTools, renderMentionIcon: () => null }),
}))
vi.mock('@renderer/lib/chat/local-session-mention-provider', () => ({
  createLocalSessionMentionProvider: () => ({ resolveSession: io.resolveSession }),
}))
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}))

type ProviderProps = Parameters<typeof useGroupMentionProvider>[0]
const groupMembers: ProviderProps['groupMembers'] = [
  { id: 'self', name: 'Self', type: 'human' },
  { id: 'person', name: 'Alice', type: 'human' },
  { id: 'agent', name: 'Worker', type: 'agent' },
]

let root: Root | undefined
let latest: ReturnType<typeof useGroupMentionProvider> | undefined

function Harness(props: ProviderProps) {
  latest = useGroupMentionProvider(props)
  return null
}

function getProvider() {
  if (!latest) throw new Error('group mention provider did not render')
  return latest
}

async function render(overrides: Partial<ProviderProps> = {}) {
  root ??= createRoot(document.createElement('div'))
  await act(async () => {
    root?.render(<Harness chatId="topic" isGroupChat groupMembers={groupMembers} currentUserId="self" {...overrides} />)
  })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  io.resolveSession.mockReset().mockResolvedValue(null)
  followRendererSession('SIGNED_IN', 'self')
  holdContacts('self', [{ id: 'person', display_name: 'Alice', avatar: null, alias: 'Pilot' }])
})
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  latest = undefined
  vi.unstubAllGlobals()
})

describe('useGroupMentionProvider', () => {
  it('finds a member by my alias and still writes their own name', async () => {
    await render()
    const { mentionProvider, members, pickOf } = getProvider()
    const [item] = await mentionProvider.search('pil')
    expect([item!.id, item!.label, item!.name]).toEqual(['person', 'Alice', 'Alice'])
    expect(members.find((member) => member.id === 'person')?.alias).toBe('Pilot')
    expect(pickOf(item!)).toEqual({ userId: 'person', displayName: 'Alice' })
  })

  it('offers the same pinyin matches from full-width keyboards without outranking an exact name', async () => {
    await render({ groupMembers: [
      { id: 'zhang', name: '张三', type: 'human' },
      { id: 'initials', name: 'ZS', type: 'human' },
      { id: 'other', name: '李四', type: 'human' },
    ] })
    const { mentionProvider } = getProvider()
    const ids = async (query: string) => (await mentionProvider.search(query)).map(item => item.id)
    expect(await ids('zs')).toEqual(['initials', 'zhang'])
    expect(await ids('ＺＳ')).toEqual(['initials', 'zhang'])
    expect(await ids('Ｚｈａｎｇ　Ｓａｎ')).toEqual(['zhang'])
    expect(await ids('Ｚ９')).toEqual([])
  })

  it('matches an alias and selects the member by their canonical identity', async () => {
    await render()
    const { members, mentionProvider, pickOf } = getProvider()
    expect(members.map(item => item.id)).toEqual(['__all__', 'person', 'agent'])

    const [option] = await mentionProvider.search('Pilot')
    expect(option).toMatchObject({ id: 'person', label: 'Alice', role: 'human', description: 'composer.mentionRoleHuman' })
    if (!option) throw new Error('missing alias result')
    expect(pickOf(option)).toEqual({ userId: 'person', displayName: 'Alice' })
    const everyone = (await mentionProvider.search('')).find(item => item.id === MENTION_ALL_USER_ID)
    if (!everyone) throw new Error('missing everyone result')
    expect(everyone).toMatchObject({ id: MENTION_ALL_USER_ID, name: 'composer.mentionAll' })
    expect(pickOf(everyone)).toBeNull()
    expect(mentionProvider.isQueryActive('Pilot ')).toBe(false)
  })

  it('my names for people not read yet: the members are offered all the same, by their own names, and the names are asked for once', async () => {
    queryClient.clear()
    const read = vi.spyOn(contactsService, 'getContactAliases').mockReturnValue(new Promise(() => {}))
    await render()
    expect((await getProvider().mentionProvider.search('Ali')).map(item => item.id)).toEqual(['person'])
    await getProvider().mentionProvider.search('')
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    read.mockRestore()
  })

  it('keeps search closed when mentions are disabled or the surface is outside a group', async () => {
    await render({ enabled: false })
    let provider = getProvider().mentionProvider
    expect(provider.emptyLabel).toBeUndefined()
    expect(provider.isQueryActive('Worker')).toBe(false)
    expect(await provider.search('Worker')).toEqual([])

    await render({ isGroupChat: false })
    provider = getProvider().mentionProvider
    expect(getProvider().members).toEqual([])
    expect(await provider.search('Worker')).toEqual([])
  })

  it('keeps group membership annotations and file references in resolved pills', async () => {
    await render()
    const { mentionProvider, pickOf } = getProvider()
    const direct = mentionProvider.resolve('aid:agent', 'Worker')
    expect(direct).toMatchObject({ id: 'aid:agent', role: 'agent', kind: 'custom' })
    if (!direct) throw new Error('missing member')
    expect(pickOf(direct)).toEqual({ userId: 'agent', displayName: 'Worker' })

    io.resolveSession.mockResolvedValueOnce({ id: 'outside', label: 'aid:outside', name: 'Guest', kind: 'custom', role: 'agent' })
    expect(await mentionProvider.resolveSession('session')).toMatchObject({ annotation: 'composer.notInGroup' })
    expect(io.resolveSession).toHaveBeenCalledExactlyOnceWith('session')
    expect(await mentionProvider.resolveSession('unknown')).toBeNull()

    const file = groupFileLink('11111111-2222-4333-8444-555555555555')
    expect(mentionProvider.resolve(file, 'Report')).toEqual({
      id: file, label: file, name: 'Report', kind: 'file', description: 'Report',
    })
    expect(mentionProvider.resolve('other', 'Report')).toBeNull()
  })
})
