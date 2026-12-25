import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { VoiceCallEntry } from '@renderer/features/sessions/voice-call/voice-call-control'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { followRendererSession } from '@/lib/replica'
import { saveCallDefaults } from '@renderer/features/sessions/voice-call/call-settings'

// Whether calls are available is asked again whenever an entry comes on screen, also during a call. The main process
// answers false both when the service refuses (no credit) and when the question itself fails (agentVoiceGateway.test.ts).
const mocks = vi.hoisted(() => ({ kind: 'web', available: vi.fn<() => Promise<boolean>>(), ended: vi.fn() }))
vi.mock('@/platform', async original => {
  const actual = await original<typeof import('@/platform')>()
  return { ...actual, platform: { ...actual.platform, get kind() { return mocks.kind } } }
})
vi.mock('@/lib/shellIdentity', async original => ({ ...await original<object>(), useShellIdentity: () => ({ ownerId: 'test-owner' }) }))
vi.mock('@renderer/features/sessions/acp/acp-chat-resource-manager', async original => ({
  ...await original<object>(), retainAcpChatStore: () => () => {},
}))
vi.mock('@renderer/features/sessions/voice-call/voice-call-transport', () => {
  const transport = { request: () => mocks.available(), realtime: async () => false }
  return { desktopVoiceCallTransport: transport, deviceVoiceCallTransport: () => transport }
})
vi.mock('@renderer/features/sessions/voice-call/voice-call', () => ({
  AgentVoiceCall: class {
    constructor(private readonly options: { closed: () => void }) {}
    setPreferences() {}
    observeTranscript() {}
    async start() {}
    close() { mocks.ended(); this.options.closed() }
  },
}))

const store = {
  sessionId: 'session', projectId: 'project', runtimeSessionId: 'session', transcriptRevision: 0, session: null,
  chatState: { transcript: { state: { committedTurns: [], activeTurnSnapshot: null } } }, affordances: { isWorking: false },
} as never
const hangUp = () => page.getByRole('button', { name: '挂断' })
const entry = () => document.querySelector('[data-voice-call-entry]')

beforeEach(() => {
  setLocalePreference('zh-CN')
  followRendererSession('SIGNED_IN', 'test-owner')
  saveCallDefaults('test-owner', { noticeAccepted: true, mode: 'single' })
  mocks.available.mockReset().mockResolvedValue(true)
  mocks.ended.mockReset()
})
afterEach(() => { localStorage.removeItem('gugu.agentVoiceCall.defaults.test-owner') })

it('keeps the desktop call bar when calls are no longer available on returning to the conversation', async () => {
  mocks.kind = 'electron'
  const harness = createReactHarness()
  const show = (eligible: boolean) => harness.render(<LocalizationProvider>
    <VoiceCallEntry store={store} panel={harness.container} eligible={eligible} deviceId={null} sessionId="session" send={vi.fn()} />
  </LocalizationProvider>)
  try {
    await show(true)
    await act(async () => { await page.getByRole('button', { name: '语音通话' }).click() })
    await expect.element(hangUp()).toBeVisible()
    await show(false)
    mocks.available.mockClear().mockResolvedValue(false)
    await show(true)
    await vi.waitFor(() => expect(mocks.available).toHaveBeenCalledOnce())
    await act(async () => { await mocks.available.mock.results[0]!.value })
    await expect.element(hangUp()).toBeVisible()
    expect(mocks.ended).not.toHaveBeenCalled()
    await act(async () => { await hangUp().click() })
    expect(mocks.ended).toHaveBeenCalledOnce()
    // Availability still decides whether the next call can start.
    expect(entry()).toBeNull()
  } finally {
    harness.cleanup()
  }
})

it('does not hang up a phone call when the question asked on opening the page comes back negative', async () => {
  mocks.kind = 'capacitor'
  const harness = createReactHarness()
  const open = (key: string) => harness.render(<LocalizationProvider>
    <VoiceCallEntry key={key} mobileOwnerId="test-owner" panel={harness.container} eligible deviceId="host" sessionId="session" send={vi.fn()} />
  </LocalizationProvider>)
  try {
    await open('first')
    await expect.element(page.getByTestId('phone-voice-call')).toBeVisible()
    let answer!: (available: boolean) => void
    mocks.available.mockReturnValue(new Promise(resolve => { answer = resolve }))
    await open('again')
    await act(async () => { await page.getByTestId('phone-voice-call').click() })
    await expect.element(hangUp()).toBeVisible()
    await act(async () => { answer(false) })
    await expect.element(hangUp()).toBeVisible()
    expect(mocks.ended).not.toHaveBeenCalled()
    await act(async () => { await hangUp().click() })
    expect(mocks.ended).toHaveBeenCalledOnce()
    expect(entry()).toBeNull()
  } finally {
    harness.cleanup()
  }
})
