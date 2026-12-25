import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { VoiceCallEntry } from '@renderer/features/sessions/voice-call/voice-call-control'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { followRendererSession } from '@/lib/replica'
import type { Notice } from '@/lib/notices'
import type { VoiceCallOffer } from '../../../../../shared/agent-voice-call'
import { windowCall } from '@renderer/features/sessions/voice-call/window-call'
import { VoiceCallSlot } from '@renderer/features/sessions/voice-call/voice-call-slot'
import { readCallDefaults, saveCallDefaults } from '@renderer/features/sessions/voice-call/call-settings'

// What the service says is asked when an entry comes on screen, also during a call, and again at every press.
const mocks = vi.hoisted(() => ({ kind: 'web', micDenied: false, requests: [] as string[], available: vi.fn<() => Promise<VoiceCallOffer | boolean>>(),
  microphones: [] as { kind: string }[], permission: 'prompt', started: vi.fn(), ended: vi.fn(), notify: vi.fn<(notice: Notice) => void>() }))
vi.mock('@/lib/notices', async original => ({ ...await original<object>(), notify: mocks.notify }))
vi.mock('@/platform', async original => {
  const actual = await original<typeof import('@/platform')>()
  return { ...actual, platform: { ...actual.platform, get kind() { return mocks.kind } } }
})
vi.mock('@/lib/shellIdentity', async original => ({ ...await original<object>(), useShellIdentity: () => ({ ownerId: 'test-owner' }) }))
vi.mock('@renderer/features/sessions/acp/acp-chat-resource-manager', async original => ({
  ...await original<object>(), retainAcpChatStore: () => () => {},
}))
vi.mock('@renderer/features/sessions/voice-call/voice-call-transport', () => {
  const transport = {
    request: ({ type }: { type: string }) => { mocks.requests.push(type); return mocks.available() },
    realtime: async ({ type }: { type: string }) => { mocks.requests.push(`realtime ${type}`); return false },
  }
  return { desktopVoiceCallTransport: transport, deviceVoiceCallTransport: () => transport }
})
vi.mock('@renderer/features/sessions/voice-call/voice-call', () => ({
  AgentVoiceCall: class {
    constructor(private readonly options: { closed: () => void; error: (kind: string) => void }) {}
    setPreferences() {}
    observeTranscript() {}
    async start() { mocks.started(); if (mocks.micDenied) { this.options.error('micDenied'); this.close() } }
    close() { mocks.ended(); this.options.closed() }
  },
}))

const OPEN: VoiceCallOffer = { available: true, reason: null }
const NO_CREDIT: VoiceCallOffer = { available: false, reason: 'credits_exhausted' }
const store = {
  sessionId: 'session', projectId: 'project', runtimeSessionId: 'session', transcriptRevision: 0, session: null,
  chatState: { transcript: { state: { committedTurns: [], activeTurnSnapshot: null } } }, affordances: { isWorking: false },
} as never
const hangUp = () => page.getByRole('button', { name: '挂断' })
const entry = () => document.querySelector('[data-voice-call-entry]')
const button = () => page.getByRole('button', { name: '语音通话' })
const press = () => act(async () => { await button().click() })
const startButton = () => page.getByRole('button', { name: '开始通话' })
const dial = async () => { await press(); await act(async () => { await startButton().click() }) }
const said = (text: Notice['title'] | Notice['description']) => typeof text === 'function' ? text() : text
/** The one notice of the last press: its title, description and button. */
const refusal = async () => {
  await vi.waitFor(() => expect(mocks.notify).toHaveBeenCalledOnce())
  const { title, description, action } = mocks.notify.mock.calls[0]![0]
  mocks.notify.mockClear()
  return [said(title), said(description), said(action?.label)]
}

let harness: ReturnType<typeof createReactHarness>
type Shown = { eligible?: boolean; reachable?: boolean; key?: string }
const desktop = ({ eligible = true, reachable = true }: Shown = {}) => harness.render(<LocalizationProvider>
  <VoiceCallSlot sessionId="session" />
  <VoiceCallEntry store={store} panel={harness.container} eligible={eligible} reachable={reachable} deviceId={null} sessionId="session" send={vi.fn()} />
</LocalizationProvider>)
const phone = ({ reachable = true, key }: Shown = {}) => harness.render(<LocalizationProvider>
  <VoiceCallSlot sessionId="session" />
  <VoiceCallEntry key={key} mobileOwnerId="test-owner" panel={harness.container} eligible reachable={reachable} deviceId="host" sessionId="session" send={vi.fn()} />
</LocalizationProvider>)
const settled = () => act(async () => { await Promise.allSettled(mocks.available.mock.results.map(result => result.value)) })

beforeEach(() => {
  setLocalePreference('zh-CN')
  followRendererSession('SIGNED_IN', 'test-owner')
  saveCallDefaults('test-owner', { mode: 'single' })
  mocks.requests.length = 0
  mocks.microphones = [{ kind: 'audioinput' }]
  mocks.permission = 'prompt'
  vi.spyOn(navigator.mediaDevices, 'enumerateDevices').mockImplementation(async () => mocks.microphones as MediaDeviceInfo[])
  vi.spyOn(navigator.permissions, 'query').mockImplementation(async () => ({ state: mocks.permission }) as PermissionStatus)
  mocks.kind = 'electron'
  mocks.micDenied = false
  mocks.available.mockReset().mockResolvedValue(OPEN)
  for (const mock of [mocks.started, mocks.ended, mocks.notify]) mock.mockReset()
  harness = createReactHarness()
})
afterEach(() => {
  windowCall.get()?.close()
  harness.cleanup()
  vi.restoreAllMocks()
  // The account leaves with what it was told.
  followRendererSession('SIGNED_OUT', null)
  localStorage.removeItem('gugu.agentVoiceCall.defaults.test-owner')
})

it.each([
  ['credit ran out', () => Promise.resolve(NO_CREDIT)],
  ['the question failed', () => Promise.reject(new Error('offline'))],
])('keeps the desktop call bar on returning to the conversation when %s', async (_name, answer) => {
  await desktop()
  await dial()
  await expect.element(hangUp()).toBeVisible()
  expect(entry()).toBeNull()
  await desktop({ eligible: false })
  mocks.available.mockClear().mockImplementation(answer)
  await desktop()
  await vi.waitFor(() => expect(mocks.available).toHaveBeenCalledOnce())
  await settled()
  await expect.element(hangUp()).toBeVisible()
  expect(mocks.ended).not.toHaveBeenCalled()
  await act(async () => { await hangUp().click() })
  expect(mocks.ended).toHaveBeenCalledOnce()
})

it('does not hang up a phone call when the question asked on opening the page comes back negative', async () => {
  mocks.kind = 'capacitor'
  await phone({ key: 'first' })
  await expect.element(button()).toBeVisible()
  let answer!: (offer: VoiceCallOffer) => void
  mocks.available.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
  await phone({ key: 'again' })
  await dial()
  await expect.element(hangUp()).toBeVisible()
  await act(async () => { answer(NO_CREDIT) })
  await expect.element(hangUp()).toBeVisible()
  expect(mocks.ended).not.toHaveBeenCalled()
  await act(async () => { await hangUp().click() })
  expect(mocks.ended).toHaveBeenCalledOnce()
})

it.each([
  ['the app went to the background', async () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  }],
  ['the person left the conversation', () => harness.render(<LocalizationProvider><i /></LocalizationProvider>)],
])('says once that a phone call ended when %s', async (_case, cut) => {
  mocks.kind = 'capacitor'
  await phone()
  await dial()
  await expect.element(hangUp()).toBeVisible()
  await cut()
  expect(mocks.ended).toHaveBeenCalledOnce()
  expect(await refusal()).toEqual(['通话已结束', undefined, undefined])
})

it('says nothing when the person hangs up, or leaves without a call', async () => {
  mocks.kind = 'capacitor'
  await phone()
  await dial()
  await act(async () => { await hangUp().click() })
  await harness.render(<LocalizationProvider><i /></LocalizationProvider>)
  expect(mocks.ended).toHaveBeenCalledOnce()
  expect(mocks.notify).not.toHaveBeenCalled()
})

it('asks at every press, says why a call cannot start, and starts one as soon as it can', async () => {
  mocks.available.mockResolvedValue(NO_CREDIT)
  await desktop()
  await press()
  expect(await refusal()).toEqual([expect.stringContaining('积分'), undefined, '充值'])
  mocks.available.mockResolvedValue({ available: false, reason: 'membership_required' })
  await press()
  expect(await refusal()).toEqual(['打不了电话', '开通会员后可用', '开通会员'])
  mocks.available.mockResolvedValue({ available: false, reason: 'forbidden' })
  await press()
  expect(await refusal()).toEqual(['打不了电话', '请切换到个人身份后通话。', undefined])
  mocks.available.mockRejectedValue(new Error('offline'))
  await press()
  expect(await refusal()).toEqual(['打不了电话', '无法连接咕咕，请检查网络。', undefined])
  expect(mocks.started).not.toHaveBeenCalled()
  expect(page.getByRole('dialog').query()).toBeNull()
  mocks.available.mockResolvedValue(OPEN)
  await dial()
  await expect.element(hangUp()).toBeVisible()
  expect(mocks.started).toHaveBeenCalledOnce()
  expect(mocks.notify).not.toHaveBeenCalled()
})

it('opens the dialog at once, and closing it leaves nothing behind', async () => {
  const microphone = vi.spyOn(navigator.mediaDevices, 'getUserMedia')
  await desktop()
  await expect.element(button()).toBeVisible()
  let answer!: (offer: VoiceCallOffer) => void
  mocks.available.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
  mocks.requests.length = 0
  await press()
  await expect.element(startButton()).toBeDisabled()
  await expect.element(page.getByText('通话语音、你交代的事和智能体的回复会发给豆包，回复里可能有文件内容。')).toBeVisible()
  await act(async () => { answer(OPEN) })
  await expect.element(startButton()).toBeEnabled()
  await act(async () => { await page.getByRole('button', { name: '关闭' }).click() })
  await expect.element(button()).toBeEnabled()
  expect(mocks.requests).toEqual(['available'])
  expect(microphone).not.toHaveBeenCalled()
  expect(mocks.started).not.toHaveBeenCalled()
  expect(windowCall.get()).toBeNull()
})

it('drops an answer that comes after the dialog was closed', async () => {
  await desktop()
  await expect.element(button()).toBeVisible()
  let answer!: (offer: VoiceCallOffer) => void
  mocks.available.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
  await press()
  await act(async () => { await page.getByRole('button', { name: '关闭' }).click() })
  await act(async () => { answer(NO_CREDIT) })
  await vi.waitFor(() => expect(page.getByRole('dialog').query()).toBeNull())
  expect(mocks.notify).not.toHaveBeenCalled()
})

it('says there is no microphone, or that it is refused, before the dialog', async () => {
  await desktop()
  mocks.microphones = [{ kind: 'audiooutput' }]
  await press()
  expect(await refusal()).toEqual(['打不了电话', '无法使用麦克风，请检查系统权限和输入设备。', undefined])
  mocks.permission = 'denied'
  await press()
  expect(await refusal()).toEqual(['未获得麦克风权限', '请在系统设置中允许咕咕使用麦克风。', '打开系统设置'])
  expect(page.getByRole('dialog').query()).toBeNull()
})

it('keeps the voice, the rate and the greeting folded in the dialog', async () => {
  await desktop()
  await press()
  await expect.element(page.getByRole('slider', { name: '语速' })).not.toBeInTheDocument()
  await act(async () => { await page.getByRole('button', { name: '通话设置' }).click() })
  await act(async () => { await page.getByRole('button', { name: '音色 默认' }).click() })
  await act(async () => { await page.getByText('Vivi 2.0').click() })
  document.querySelector<HTMLInputElement>('input[type=range]')!.focus()
  await act(async () => { await userEvent.keyboard('{ArrowRight}{ArrowRight}{ArrowRight}') })
  await expect.element(page.getByRole('switch', { name: '接通后打招呼' })).toBeVisible()
  await expect.element(page.getByRole('button', { name: '普通模式通话提示词' })).toBeVisible()
  expect(readCallDefaults('test-owner').preferences).toEqual({ speaker: 'vivi', rate: 15 })
})

it.each([
  ['the service is not open', async () => ({ available: false, reason: 'model_unavailable' })],
  ['nobody could say yet', async () => { throw new Error('offline') }],
  ['a computer on an older version answers without a reason', async () => false],
])('shows no button while %s', async (_name, answer) => {
  mocks.kind = 'capacitor'
  mocks.available.mockImplementation(answer)
  await phone()
  await vi.waitFor(() => expect(mocks.available).toHaveBeenCalledOnce())
  await settled()
  expect(entry()).toBeNull()
})

it('says to call from the session\'s own computer', async () => {
  await desktop({ reachable: false })
  await press()
  expect(await refusal()).toEqual(['打不了电话', '请到会话所在的那台电脑上打。', undefined])
  expect(mocks.started).not.toHaveBeenCalled()
})

it('keeps the phone button of a computer that went offline only where calls were seen open', async () => {
  mocks.kind = 'capacitor'
  await phone({ reachable: false })
  expect(entry()).toBeNull()
  expect(mocks.available).not.toHaveBeenCalled()
  await phone()
  await expect.element(button()).toBeVisible()
  await phone({ reachable: false })
  await press()
  expect(await refusal()).toEqual(['打不了电话', '设备离线', undefined])
  expect(mocks.started).not.toHaveBeenCalled()
})

it('points a refused microphone to the system settings', async () => {
  mocks.micDenied = true
  await desktop()
  await dial()
  expect(await refusal()).toEqual(['未获得麦克风权限', '请在系统设置中允许咕咕使用麦克风。', '打开系统设置'])
  await expect.element(button()).toBeVisible()
  expect(hangUp().query()).toBeNull()
})

it('starts nothing when the person left the conversation before the answer', async () => {
  await desktop()
  await expect.element(button()).toBeVisible()
  let answer!: (offer: VoiceCallOffer) => void
  mocks.available.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
  await press()
  await desktop({ eligible: false })
  await act(async () => { answer(OPEN) })
  await desktop()
  await expect.element(button()).toBeVisible()
  expect(page.getByRole('dialog').query()).toBeNull()
  expect(mocks.started).not.toHaveBeenCalled()
})
