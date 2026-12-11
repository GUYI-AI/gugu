// @vitest-environment jsdom
// What the person reads when a send is refused: the real outbox host, send path and notice host; only the transport is the test's.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../../support/testHarness'
import { installOutboxCore, settle } from '../../../helpers/sessionInputOutbox'
import { NoticeHost } from '../../../../apps/desktop/src/components/NoticeHost'
import { OutboxHost } from '../../../../apps/desktop/src/hooks/useOutboxHost'
import { enqueueSessionInput, state } from '../../../../apps/desktop/src/lib/outbox/kinds/sessionInput'
import { installAcpChatStoreHost } from '../../../../apps/desktop/src/session/renderer/features/sessions/acp/acp-chat-store.test-host'
import { SessionInputAdmissionError } from '@gugu/core/shared/sessionInputAdmission'
import { setLocalePreference } from '@/i18n'

const phone = vi.hoisted(() => ({ send: vi.fn() }))
vi.mock('@renderer/lib/acp/runtime-client', () => ({ getAcpRuntimeClient: async () => ({}) }))
vi.mock('@/lib/sessionPublication', async original => ({ ...await original<object>(), getRendererSession: () => ({ user: { id: 'owner' } }), observeRendererSession: () => () => {} }))
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: [], phones: [{ device_id: 'phone', is_online: true, capabilities: { host_kind: 'phone' } }] }) }))
vi.mock('@/mobile/local-agent/phoneHostRpc', () => ({ invokePhoneHost: phone.send }))
vi.mock('@/hooks/useLocalSessionDirectory', () => ({ useLocalSessionDirectory: () => undefined }))
vi.mock('@/lib/outbox/legacy', () => ({ importLegacyWrites: async () => {} }))
vi.mock('@/components/chat/ChatSummariesHost', () => ({ ChatSummariesHost: () => null }))
vi.mock('@/components/chat/NativeConversationReadHost', () => ({ NativeConversationReadHost: () => null }))

installAcpChatStoreHost()
const { AcpChatStore } = await import('../../../../apps/desktop/src/session/renderer/features/sessions/acp/acp-chat-store')
await import('@renderer/lib/stores/app-state')

let harness: ReturnType<typeof createReactHarness>, core: ReturnType<typeof installOutboxCore>
const notice = () => document.querySelector('[data-sonner-toast]')?.textContent
beforeEach(async () => {
  setLocalePreference('zh-CN')
  harness = createReactHarness(); core = installOutboxCore({ accountId: 'owner' })
  await harness.render(<><OutboxHost accountId="owner" /><NoticeHost /></>)
})
afterEach(() => { harness.cleanup(); core.dispose(); phone.send.mockReset() })

it.each([false, true])('a /clear sent while the agent works says why it was not sent (inserted: %s)', async insert => {
  const store = new AcpChatStore(`refused-${insert}`, 'project')
  store.session = { sessionState: { current: () => ({ lifecycle: 'working', pendingPermissions: [], activeTurnId: 'turn', queuedPrompts: [] }) } } as never
  const accepted = vi.fn()
  await act(async () => { await store.submitPrompt('/clear', [], undefined, [], insert, accepted).catch(() => {}); await settle() })
  await vi.waitFor(() => expect(notice()).toContain('智能体还在干活，完成后再发 /clear。'))
  expect(notice()).not.toContain('请重试')
  expect(accepted).not.toHaveBeenCalled()
  expect(state().rows).toEqual([])
})

it.each(['/compact', '/clear'])('%s sent to a working phone agent says the phone does not have it', async text => {
  phone.send.mockRejectedValue(new SessionInputAdmissionError('手机智能体还不支持这个命令', 'rejected', 'unsupported'))
  await act(async () => { await enqueueSessionInput({ deviceId: 'phone', sessionId: 'task', text, queued: false, steerIfBusy: true }).catch(() => {}); await settle() })
  await vi.waitFor(() => expect(notice()).toContain('手机智能体还不支持这个命令'))
  expect(state().rows).toMatchObject([{ text, admission: 'rejected' }])
})
