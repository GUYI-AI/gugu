// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { groupFileLink } from '@gugu/core/shared/ui/guguLink'
import type { MentionItem } from '@gugu/session-ui/react/components'
import { useGroupMentionProvider } from '@/components/chat/useGroupMentionProvider'
import { MENTION_ALL_USER_ID } from '@/lib/mention'

const io = vi.hoisted(() => ({
  resolveSession: vi.fn<(id: string) => Promise<MentionItem | null>>(),
  creationTools: new Map(),
  contacts: [{ id: 'person', alias: 'Pilot' }],
  store: { chats: [{ id: 'topic', avatar: null, source_chat_id: 'group' }], identitiesById: {} },
}))

vi.mock('@/store/contactsContext', () => ({ useContactsStore: () => ({ contacts: io.contacts }) }))
vi.mock('@/store/chatContext', () => ({
  useChatStoreSelect: (pick: (store: typeof io.store) => unknown) => pick(io.store),
}))
vi.mock('@/hooks/useAgentActivityMs', () => ({
  useAgentActivityMs: () => () => 0,
}) satisfies Pick<typeof import('@/hooks/useAgentActivityMs'), 'useAgentActivityMs'>)
vi.mock('@/lib/projectGroupChatsBridge', () => ({ useProjectGroupMembers: () => new Map<string, Set<string>>() }))
vi.mock('@renderer/lib/chat/use-session-agent-creation-tools', () => ({
  useSessionAgentCreationTools: () => ({ byEngine: io.creationTools, renderMentionIcon: () => null }),
}))
vi.mock('@renderer/lib/chat/local-session-mention-provider', () => ({
  createLocalSessionMentionProvider: () => ({ resolveSession: io.resolveSession }),
}))
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, values?: { version: number }) => values ? `${key} ${values.version}` : key }),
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
})
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  latest = undefined
  vi.unstubAllGlobals()
})

describe('useGroupMentionProvider', () => {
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

  it('keeps group membership annotations and versioned file references in resolved pills', async () => {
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

    const file = groupFileLink('11111111-2222-4333-8444-555555555555', { version: 2 })
    expect(mentionProvider.resolve(file, 'Report')).toEqual({
      id: file, label: file, name: 'Report', kind: 'file', description: 'Report (filePill.picked 2)',
    })
    expect(mentionProvider.resolve('other', 'Report')).toBeNull()
  })
})
