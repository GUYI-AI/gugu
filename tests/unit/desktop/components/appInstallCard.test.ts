// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { AppInstallCard } from '@gugu/core/shared/ui/agentCardModels'
import { createNode, createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

const card: AppInstallCard = { v: 1, type: 'app-install', agentName: 'Helper', text: 'Calendar', deviceId: 'host', machineLabel: 'Host', sessionId: 'session' }
const request = { requestId: 'ask', requester: { name: 'Helper', agentUserId: 'agent' }, manifest: { name: 'Calendar' } }
const origin = { source: 'app-install', payload: { approvalChatId: 'group', request } }
const item = { kind: 'permission', itemId: 'ask', state: 'pending', origin, options: [] }
let displayName = 'Helper'
vi.mock('../../../../apps/desktop/src/lib/avatarIdentity', async original => ({
  ...await original<object>(), useAvatarIdentity: (id: string) => id === 'agent' ? { display_name: displayName } : null,
}))
let viewer = 'owner'
let link = 'ok'
let current = item
const read = vi.fn()
vi.mock('../../../../apps/desktop/src/hooks/useAgentHarnessIdentity', () => ({ useAgentHarnessIdentity: () => 'claude' }))
vi.mock('../../../../apps/desktop/src/store/auth', async original => ({ ...await original<object>(), useAuth: () => ({ user: { id: viewer } }) }))
vi.mock('../../../../apps/desktop/src/store/devicesContext', async original => ({
  ...await original<object>(), useDevicesStore: () => ({ devices: [{ device_id: 'host', is_current_device: false }] }),
}))
vi.mock('../../../../apps/desktop/src/components/session-watch/use-timeline-session', () => ({
  useTimelineSession: (_client: unknown, _by: string, device: string | null, session: string | null, enabled: boolean) => {
    read(device, session, enabled)
    return { timeline: { settlements: { ask: current } }, link }
  },
}))

const { AppInstallCardView } = await import('../../../../apps/desktop/src/components/chat/AppInstallCardView')
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness(); viewer = 'owner'; displayName = 'Helper'; current = item; link = 'ok'; read.mockClear() })
afterEach(() => { harness.cleanup() })

async function render(overrides: Partial<MessageItem> = {}, readOnly = false) {
  const message = { id: 'ask', chat_id: 'group', sender_user_id: 'agent', to_user_ids: ['owner'], is_whisper: true,
    created_at: new Date().toISOString(), ...overrides } as MessageItem
  await renderWithAppProviders(harness, createNode(AppInstallCardView, { card, message, readOnly, time: '10:00' }))
  return harness.container.querySelectorAll('button').length
}

describe('private install card', () => {
  it('follows the exact host request and shows both choices', async () => {
    expect(await render()).toBe(2)
    expect(read).toHaveBeenCalledWith('host', 'session', true)
    expect(harness.container.textContent).toContain('Calendar')
    expect(harness.container.textContent).toContain('Host')
  })
  it('identifies the same sender by the current name and the name at request time after a rename', async () => {
    expect(await render()).toBe(2)
    displayName = 'Renamed'
    expect(await render()).toBe(2)
    expect(harness.container.textContent).toContain('Renamed')
    expect(harness.container.textContent).toContain('Helper')
    current = { ...item, state: 'resolved' }
    expect(await render()).toBe(0)
    expect(harness.container.textContent).toContain('Renamed')
    expect(harness.container.textContent).toContain('Helper')
    expect(request.requester.name).toBe('Helper')
  })
  it.each(['peer', 'history', 'old', 'public'])('never reads a private stream for %s', async variant => {
    if (variant === 'peer') viewer = 'peer'
    expect(await render(variant === 'old' ? { created_at: new Date(0).toISOString() } : { is_whisper: variant !== 'public' }, variant === 'history')).toBe(0)
    expect(read).toHaveBeenCalledWith(null, null, false)
  })
  it.each(['cancelled', 'resolved', 'lost', 'sender', 'chat', 'copy', 'identity'])('has no controls after %s changes', async variant => {
    if (variant === 'cancelled' || variant === 'resolved') current = { ...item, state: variant }
    if (variant === 'lost') link = 'lost'
    if (variant === 'identity') current = { ...item, itemId: 'other' }
    expect(await render(variant === 'sender' ? { sender_user_id: 'other' } : variant === 'chat' ? { chat_id: 'other' } :
      variant === 'copy' ? { id: 'copy' } : {})).toBe(0)
  })
})
