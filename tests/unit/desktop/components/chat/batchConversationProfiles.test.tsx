// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ profiles: {} as Record<string, { device_id: string }>, asked: [] as string[] }))

vi.mock('@/store/chatContext', () => ({
  useChatStore: () => ({
    chats: [{ id: 'chat', kind: 'dm', name: null, peer_user_id: 'agent' }], profilesById: mocks.profiles,
    identitiesById: { agent: { type: 'agent', id: 'agent', owner_user_id: 'owner', display_name: 'Fixture Agent' } },
  }),
}))
vi.mock('@/store/contactsContext', () => ({ useContactsStore: () => ({ removeOwnedAgent: vi.fn() }) }))
vi.mock('@/components/toastContext', () => ({ useToast: () => ({ toast: vi.fn() }) }))
vi.mock('@/hooks/useMarkChatsRead', () => ({ useMarkChatsRead: () => vi.fn() }))
vi.mock('@/session/renderer/lib/remote-sessions/session-directory', () => ({
  directoryRows: () => [], useDirectoryDevices: () => [], useDeviceSessions: () => [],
}))
vi.mock('@/lib/archiveOwnedAgent', () => ({ confirmOwnedAgentsArchive: vi.fn(), shortNameList: vi.fn() }))
vi.mock('@/lib/replica', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/replica')>(),
  useReplica: (model: { name: string }, args: unknown[] | null) => { if (args) mocks.asked.push(model.name) },
}))

const { useBatchConversationActions } = await import('@/components/chat/selection/useBatchConversationActions')
const { ownedAgents } = await import('@/lib/ownedAgents')
const { installOwnedAgentEntry } = await import('@/lib/agents/ownedAgentConversation')

it('reads my agents, whose profiles the list does not bring, so that a selected one can be archived', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const uninstall = installOwnedAgentEntry({ open: () => false, owns: () => true })
  let archive: string[] = []
  function Probe() { archive = useBatchConversationActions(['chat']).actions.archive.map((item) => item.id); return null }
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(<Probe />))
  expect(mocks.asked).toEqual([(ownedAgents as unknown as { name: string }).name])
  expect(archive).toEqual([])
  mocks.profiles = { agent: { device_id: 'device' } }
  await act(async () => root.render(<Probe key="read" />))
  expect(archive).toEqual(['agent'])
  await act(async () => root.unmount())
  uninstall()
})
