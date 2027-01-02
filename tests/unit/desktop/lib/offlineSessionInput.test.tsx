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
vi.mock('../../../../apps/desktop/src/lib/files/fileSizeLimit', () => ({ useFileSizeLimit: () => undefined }))
/** The queue under the composer was told to wait for the connection. */
const queue = vi.hoisted(() => ({ waiting: false }))
const waits = () => queue.waiting
vi.mock('../../../../apps/desktop/src/components/chat/SessionInputQueue', async original => { const real = await original<typeof import('../../../../apps/desktop/src/components/chat/SessionInputQueue')>(); return { ...real, SessionInputQueue: (props: Parameters<typeof real.SessionInputQueue>[0]) => { queue.waiting = props.waitingForConnection === true; return real.SessionInputQueue(props) } } })
const scope = vi.hoisted(() => ({ watch: {} as Partial<ReturnType<typeof import('../../../../apps/desktop/src/components/session-watch/useAgentWatchSession')['useAgentWatchSession']>>, pendingPrompt: null as import('@session-chat/state/pending-prompt').PendingPrompt | null, devices: [{ device_id: 'offline-host', is_online: false, capabilities: {} }] }))
vi.mock('../../../../apps/desktop/src/lib/sessionPublication', async original => ({ ...await original<object>(), getRendererSession: () => ({ user: { id: 'offline-owner' } }) }))
vi.mock('../../../../apps/desktop/src/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: scope.devices, phones: [] }) }))
vi.mock('../../../../apps/desktop/src/hooks/useMobileShell', () => ({ useMobileShell: () => false, readMobileShell: () => false }))
vi.mock('../../../../apps/desktop/src/components/session-watch/sessionpage-rpc', () => ({ SessionpageRpcError: class extends Error {}, machineAppVersion: () => null, fetchSessionOptions: vi.fn(() => new Promise(() => {})), setSessionOption: vi.fn(), onMachineEvent: () => () => {}, onLinkChange: () => () => {} }))
vi.mock('../../../../apps/desktop/src/components/session-watch/useAgentWatchSession', () => ({ useAgentWatchSession: () => ({ timeline: emptyAgentWatchTimeline(), phase: 'error', error: 'Host unreachable', pendingSends: [], reload() {}, loadOlder: async () => undefined, cancel() {}, respond() {}, ...scope.watch }) }))
vi.mock('../../../../apps/desktop/src/components/assistant-ui/session-transcript-view.aui', () => ({ SessionTranscriptView: ({ composerContent, pendingPrompt }: { composerContent: import('react').ReactNode; pendingPrompt: import('@session-chat/state/pending-prompt').PendingPrompt | null }) => { scope.pendingPrompt = pendingPrompt; return <div>{composerContent}</div> } }))
vi.mock('../../../../apps/desktop/src/session/renderer/features/apps/installed-apps', async (importOriginal) => ({ ...await importOriginal<object>(), useInstalledApps: () => ({ state: 'value', value: { enabledTabContributions: [] }, stale: false, error: null }) }))
vi.mock('../../../../apps/desktop/src/components/ui/sheetStack', async original => ({ ...await original<object>(), useBackLayer() {} }))
vi.mock('../../../../apps/desktop/src/session/renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }))
vi.mock('../../../../apps/desktop/src/session/renderer/localization/locale-store', async original => ({ ...await original<object>(), translateSessionMessage: (key: string) => key }))
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
// The window's one outbox for this account (the app's follows the replica's account).
let core: ReturnType<typeof installOutboxCore> | undefined
afterEach(() => { core?.dispose(); core = undefined; harness.cleanup(); scope.watch = {}; localStorage.clear(); vi.unstubAllGlobals() })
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

it.each([
  ['this phone, taken again by itself', 'phone', true, null, null, null],
  ['this phone, refusing its own page', 'phone', true, 'not ready', 'host_not_ready', 'connecting'],
  ['this phone, answering but not able to read the record', 'phone', true, 'unreadable', 'record_unreadable', null],
  ['another phone, refusing', 'phone', false, 'not ready', 'host_not_ready', 'connecting'],
  ['a computer that gives no answer', 'computer', false, 'no answer', 'timeout', 'connecting'],
  ['a computer, answering but not able to read the record', 'computer', false, 'unreadable', 'timeline_failed', null],
  ['a computer, answering in a code not known here', 'computer', false, 'odd', 'something_new', null],
] as const)('says that the line is lost, and waits with what is sent, only when nobody answers there: %s', async (_case, host, local, error, errorCode, said) => {
  stubVisibleIntersection()
  core = installOutboxCore({ accountId: 'offline-owner' })
  scope.watch = { phase: 'ready', link: 'lost', error, errorCode }
  const session = { conversationId: 'lost-session', projectId: 'project', title: 'A task', runtime: 'acp', agentStatus: 'working', status: { status: 'working', detail: null } } as unknown as SessionpageSessionSummary
  const machine = device('lost-machine', [], host === 'phone' ? { platform: 'android', capabilities: { terminals: [], runtimes: ['pi'], host_kind: 'phone', host_runtime_capability: 1 } } : {})
  await renderWithAppProviders(harness, <><SessionInputOutboxHost accountId="offline-owner" /><SessionTimelinePage device={machine} local={local} session={session} onBack={() => {}} /></>)
  await vi.waitFor(() => expect(harness.container.querySelector('[data-testid="prompt-editor"]')).not.toBeNull())
  expect(harness.container.querySelector('[data-testid="agent-watch-connection-status"]')?.getAttribute('data-state') ?? null).toBe(said)
  expect(waits()).toBe(said !== null)
})
