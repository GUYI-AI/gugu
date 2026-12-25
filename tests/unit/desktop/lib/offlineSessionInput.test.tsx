// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createReactHarness, device, renderWithAppProviders } from '../../../support/testHarness'
import { readComposer } from '../../../support/composerEditor'
import { stubVisibleIntersection } from '../../../support/visibleIntersection'
import { OutboxHost as SessionInputOutboxHost } from '../../../../apps/desktop/src/hooks/useOutboxHost'
import { installOutboxCore } from '../../../helpers/sessionInputOutbox'
import { SessionTimelinePage } from '../../../../apps/desktop/src/components/session-watch/SessionTimelinePage'
import { emptyAgentWatchTimeline } from '../../../../apps/desktop/src/components/session-watch/agent-watch-store'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { chatService } from '@/lib/chat'
import { sessionFlowText } from '../../../../apps/desktop/src/components/session-watch/session-flow-catalog'
import { handoffNativeComposer } from '../../../../apps/desktop/src/lib/nativeComposerHandoff'
const notify = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/lib/notices', async original => ({ ...await original<object>(), notify }))
const scope = vi.hoisted(() => ({ pendingPrompt: null as import('@session-chat/state/pending-prompt').PendingPrompt | null, devices: [{ device_id: 'offline-host', is_online: false, capabilities: {} }] }))
vi.mock('../../../../apps/desktop/src/lib/sessionPublication', async original => ({ ...await original<object>(), getRendererSession: () => ({ user: { id: 'offline-owner' } }) }))
vi.mock('../../../../apps/desktop/src/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: scope.devices, phones: [] }) }))
vi.mock('../../../../apps/desktop/src/hooks/useMobileShell', () => ({ useMobileShell: () => false, readMobileShell: () => false }))
vi.mock('../../../../apps/desktop/src/components/session-watch/sessionpage-rpc', () => ({ SessionpageRpcError: class extends Error {}, machineAppVersion: () => null, fetchSessionOptions: vi.fn(() => new Promise(() => {})), setSessionOption: vi.fn() }))
vi.mock('../../../../apps/desktop/src/components/session-watch/useAgentWatchSession', () => ({ useAgentWatchSession: () => ({ timeline: emptyAgentWatchTimeline(), phase: 'error', error: 'Host unreachable', pendingSends: [], reload() {}, loadOlder: async () => undefined, cancel() {}, respond() {} }) }))
vi.mock('../../../../apps/desktop/src/components/assistant-ui/session-transcript-view.aui', () => ({ SessionTranscriptView: ({ composerContent, pendingPrompt }: { composerContent: import('react').ReactNode; pendingPrompt: import('@session-chat/state/pending-prompt').PendingPrompt | null }) => { scope.pendingPrompt = pendingPrompt; return <div>{composerContent}</div> } }))
vi.mock('../../../../apps/desktop/src/session/renderer/features/apps/installed-apps', async (importOriginal) => ({ ...await importOriginal<object>(), useInstalledApps: () => ({ state: 'value', value: { enabledTabContributions: [] }, stale: false, error: null }) }))
vi.mock('../../../../apps/desktop/src/components/ui/sheetStack', async original => ({ ...await original<object>(), useBackLayer() {} }))
vi.mock('../../../../apps/desktop/src/session/renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }))
vi.mock('../../../../apps/desktop/src/session/renderer/localization/locale-store', async original => ({ ...await original<object>(), translateSessionMessage: (key: string) => key }))
vi.mock('../../../../apps/desktop/src/lib/outbox/legacy', () => ({ importLegacyWrites: async () => {} }))
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
// The window's one outbox for this account (the app's follows the replica's account).
let core: ReturnType<typeof installOutboxCore> | undefined
afterEach(() => { core?.dispose(); core = undefined; harness.cleanup(); localStorage.clear(); vi.unstubAllGlobals() })
it('accepts and visibly retains a native message without any mounted remote workspace', async () => {
  stubVisibleIntersection()
  core = installOutboxCore({ accountId: 'offline-owner' })
  const session = { conversationId: 'cold-session', projectId: 'project', title: 'Offline task', runtime: 'acp', nativeInputVersion: 2, agentStatus: 'idle', status: { status: 'idle', detail: null } } as SessionpageSessionSummary
  await renderWithAppProviders(harness, <><SessionInputOutboxHost accountId="offline-owner" /><SessionTimelinePage device={device('offline-host', [], { is_online: false })} session={session} onBack={() => {}} /></>)
  const field = () => harness.container.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!
  await vi.waitFor(() => expect(field()).not.toBeNull())
  await act(async () => { await handoffNativeComposer('cold-session', { text: 'Send when the host returns' }) })
  await vi.waitFor(() => expect(readComposer(field())).toBe('Send when the host returns'))
  await act(async () => { harness.container.querySelector<HTMLButtonElement>('button[aria-label="composer.sendMessage"]')!.click() })
  await vi.waitFor(() => expect(scope.pendingPrompt).toMatchObject({ text: 'Send when the host returns', delivery: { state: 'waiting', retryable: false } }))
  expect(scope.pendingPrompt?.delivery).toMatchObject({ state: 'waiting', error: expect.any(String), reason: expect.any(String) })
  // The transcript owns this ordinary input, so the footer must not draw a second copy.
  expect(harness.container.querySelector('[data-native-input-id]')).toBeNull()
  expect(readComposer(field())).toBe('')
})

it('keeps a message with a file in the box on an iPhone, whose agent opens none, and says so', async () => {
  stubVisibleIntersection()
  core = installOutboxCore({ accountId: 'offline-owner' })
  scope.pendingPrompt = null
  const session = { conversationId: 'phone-session', projectId: 'project', title: 'Phone task', runtime: 'acp', agentStatus: 'idle', status: { status: 'idle', detail: null }, agent: { userId: 'phone-agent' } } as SessionpageSessionSummary
  // Its file is still going up when Send is pressed.
  vi.spyOn(chatService, 'getOrCreateDM').mockReturnValue(new Promise(() => {}))
  const iPhone = device('offline-host', [], { platform: 'ios', capabilities: { terminals: [], runtimes: ['pi'], host_kind: 'phone', host_runtime_capability: 1 } })
  await renderWithAppProviders(harness, <><SessionInputOutboxHost accountId="offline-owner" /><SessionTimelinePage device={iPhone} session={session} onBack={() => {}} /></>)
  const field = () => harness.container.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!
  await vi.waitFor(() => expect(field()).not.toBeNull())
  await act(async () => { await handoffNativeComposer('phone-session', { text: 'Which products fall?', files: [new File(['sales'], 'sales.csv', { type: 'text/csv' })] }) })
  await vi.waitFor(() => expect(readComposer(field())).toBe('Which products fall?'))
  await act(async () => { harness.container.querySelector<HTMLButtonElement>('button[aria-label="composer.sendMessage"]')!.click() })
  await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ description: sessionFlowText('errors.phoneReadsNoFiles') })))
  expect(readComposer(field())).toBe('Which products fall?')
  expect(scope.pendingPrompt).toBeNull()
})
