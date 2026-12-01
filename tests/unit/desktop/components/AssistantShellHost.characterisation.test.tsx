// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CloudComputerSnapshot } from '@gugu/core/cloud/cloudComputer'
import type { TeamAccountKind } from '@/features/team/types'

type Owner = { id: string; nickname: string; avatarUrl: string; accountKind?: TeamAccountKind }

const fixtures = vi.hoisted(() => ({
  updateAgentProfile: vi.fn(async () => undefined),
  removeOwnedAgent: vi.fn(async () => undefined),
  refreshAssistant: vi.fn(async () => undefined),
  refreshCloud: vi.fn(async () => undefined),
  confirmArchive: vi.fn(async () => true),
  openAssistantPage: vi.fn(),
  owner: null as Owner | null,
  snapshot: null as CloudComputerSnapshot | null,
  localRuntime: true,
  hasContact: false,
  chatFailed: false,
}))

const contact = { id: 'assistant', display_name: 'Assistant', avatar: null, created_at: '2026-01-01' }
const local = { device_id: 'mac', label: 'Mac', is_current_device: true, is_online: true, capabilities: {} }
const cloud = { device_id: 'cloud', label: 'Cloud', is_online: true, capabilities: { assistant_home: true } }

vi.mock('@/store/auth', () => ({ useAuth: () => ({ user: fixtures.owner }) }))
vi.mock('@/store/contactsContext', () => ({
  useContactsStore: () => ({
    contacts: fixtures.hasContact ? [contact] : [],
    contactsStatus: 'loaded',
    updateAgentProfile: fixtures.updateAgentProfile,
    removeOwnedAgent: fixtures.removeOwnedAgent,
  }),
}))
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: [local, cloud] }) }))
vi.mock('@/platform', () => ({
  platform: { capabilities: { get agentRuntime() { return fixtures.localRuntime } } },
}))
vi.mock('@/lib/cloudComputer', () => ({
  cloudComputer: { refresh: fixtures.refreshCloud },
  useCloudComputer: () => ({ state: 'value', value: { available: true } }),
  cloudSnapshotOf: () => fixtures.snapshot,
  cloudFailureOf: () => null,
}))
vi.mock('@/lib/myAssistant', () => ({
  myAssistant: { refresh: fixtures.refreshAssistant },
  useMyAssistantContact: (contacts: readonly (typeof contact)[]) => ({
    contact: contacts[0] ?? null,
    reading: { state: 'value' },
    homeDeviceId: 'cloud',
  }),
  assistantIdentityState: (inContacts: boolean) => inContacts ? 'found' : 'none',
}))
vi.mock('@/components/assistant/useAssistantDm', () => ({
  useAssistantDm: (id: string | null) => ({
    chatId: id && !fixtures.chatFailed ? 'assistant-chat' : null,
    failed: fixtures.chatFailed,
  }),
}))
vi.mock('@/lib/billing/useSpendingPower', () => ({
  useSpendingPower: () => null,
  isMember: () => false,
}))
vi.mock('@/lib/archiveOwnedAgent', () => ({ confirmOwnedAgentArchive: fixtures.confirmArchive }))
vi.mock('@/lib/assistantEntry', () => ({ openAssistantPageInApp: fixtures.openAssistantPage }))
vi.mock('@/lib/shellSlots', () => ({ installShellSlots: vi.fn() }))
vi.mock('@/components/settings/CloudComputerSection', () => ({
  CloudComputerDot: () => null,
  CloudComputerRowStatus: () => null,
}))

const { AssistantShellHost } = await import('@/components/assistant/AssistantShellHost')
const { readAssistantShellBridge } = await import('@/lib/assistantShellBridge')

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  fixtures.owner = { id: 'owner', nickname: 'Owner', avatarUrl: 'owner-avatar' }
  fixtures.snapshot = { state: 'awake', deviceId: 'cloud', error: null, since: null }
  fixtures.hasContact = true
  fixtures.chatFailed = false
  fixtures.localRuntime = true
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  if (container.isConnected) {
    act(() => root.unmount())
    container.remove()
  }
  vi.unstubAllGlobals()
})

const render = () => act(async () => root.render(<AssistantShellHost />))

it('publishes the matching assistant, conversation and cloud home after the host wakes', async () => {
  await render()
  expect(fixtures.refreshAssistant).toHaveBeenCalledTimes(1)
  expect(readAssistantShellBridge()?.getSnapshot()).toMatchObject({
    ownerId: 'owner',
    ownerName: 'Owner',
    assistant: { id: 'assistant', display_name: 'Assistant' },
    assistantState: 'found',
    home: { kind: 'cloud', deviceId: 'cloud' },
    chatId: 'assistant-chat',
    chatReadFailed: false,
    canHostHere: true,
    deviceCount: 1,
  })
})

it('publishes unfinished provisioning and a failed chat lookup for a team account without local runtime', async () => {
  if (fixtures.owner) fixtures.owner.accountKind = 'team_member'
  fixtures.snapshot = { state: 'provisioning', deviceId: 'cloud', error: null, since: null }
  fixtures.hasContact = false
  fixtures.chatFailed = true
  fixtures.localRuntime = false
  await render()
  expect(fixtures.refreshAssistant).not.toHaveBeenCalled()
  expect(readAssistantShellBridge()?.getSnapshot()).toMatchObject({
    assistant: null,
    assistantState: 'none',
    chatId: null,
    chatReadFailed: true,
    home: null,
    setup: 'shell',
    member: true,
    cloudAvailable: false,
    canHostHere: false,
    preparing: true,
  })
})

it('routes bridge actions to the current assistant and clears them on unmount', async () => {
  await render()
  const bridge = readAssistantShellBridge()
  const actions = bridge?.getActions()
  if (!actions) throw new Error('Assistant shell actions were not published')
  await actions.renameAssistant('Renamed')
  expect(fixtures.updateAgentProfile).toHaveBeenCalledWith('assistant', { name: 'Renamed' })
  actions.openModel()
  actions.refreshCloud()
  await act(async () => actions.advanceSetup('connect'))
  expect(fixtures.openAssistantPage).toHaveBeenCalledWith('settings')
  expect(fixtures.refreshCloud).toHaveBeenCalledTimes(1)
  expect(bridge?.getSnapshot()?.setup).toBe('connect')
  await act(async () => actions.advanceSetup('shell'))
  expect(bridge?.getSnapshot()?.setup).toBeNull()
  act(() => root.unmount())
  container.remove()
  expect(bridge?.getActions()).toBeNull()
})
