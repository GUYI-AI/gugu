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
import { page } from 'vitest/browser'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { VoiceCallEntry } from '@renderer/features/sessions/voice-call/voice-call-control'
import type { AgentVoiceCall } from '@renderer/features/sessions/voice-call/voice-call'
import { LocalizationProvider, setLocalePreference } from '@/i18n'

import { VoiceCallSlot } from '@renderer/features/sessions/voice-call/voice-call-slot'
import { readCallDefaults, saveCallDefaults } from '@renderer/features/sessions/voice-call/call-settings'

beforeEach(() => {
  vi.spyOn(navigator.mediaDevices, 'enumerateDevices').mockResolvedValue([{ kind: 'audioinput' }] as MediaDeviceInfo[])
})
afterEach(() => {
  vi.restoreAllMocks()
  localStorage.removeItem('gugu.agentVoiceCall.defaults.test-owner')
  localStorage.removeItem('gugu.agentVoiceCall.defaults.other')
  mocks.realtime = true
  mocks.connect.mockClear()
})

const mocks = vi.hoisted(() => ({
  realtime: true,
  cancelSessionTurn: vi.fn(), changeSessionQueue: vi.fn(),
  connect: vi.fn<(options: ConstructorParameters<typeof AgentVoiceCall>[0]) => void>(),
}))
vi.mock('@/platform', async original => {
  const actual = await original<typeof import('@/platform')>()
  return { ...actual, platform: { ...actual.platform, kind: 'capacitor' } }
})
vi.mock('@/lib/sessionpageRpc', async original => ({
  ...await original<typeof import('@/lib/sessionpageRpc')>(),
  cancelSessionTurn: mocks.cancelSessionTurn, changeSessionQueue: mocks.changeSessionQueue,
}))
vi.mock('@/lib/replica', async original => {
  const actual = await original<typeof import('@/lib/replica')>()
  const offer = { available: true, reason: null }
  return {
    ...actual, valueOf: (value: unknown) => value,
    replica: (spec: Parameters<typeof actual.replica>[0]) => Object.assign(actual.replica(spec),
      spec.name === 'agentVoiceCallAvailability' ? { reread: async () => offer } : {}),
    useReplica: (spec: { name: string }) => spec.name === 'realtimeAgentVoiceCallAvailability' ? mocks.realtime : offer,
  }
})
vi.mock('@renderer/features/sessions/voice-call/voice-call', () => ({
  AgentVoiceCall: class {
    constructor(options: ConstructorParameters<typeof AgentVoiceCall>[0]) { mocks.connect(options) }
    setPreferences() {}
    async start() {}
    mute() {}
    close() {}
  },
}))

const callButton = () => page.getByRole('button', { name: /^(语音通话|Voice call)$/ })
const startCall = () => act(async () => { await page.getByRole('button', { name: /^(开始通话|Start call)$/ }).click() })

it('reports an already-ended mobile delegation without retrying Stop or removing the next prompt', async () => {
  const harness = createReactHarness()
  saveCallDefaults('test-owner', { mode: 'dual' })
  mocks.cancelSessionTurn.mockResolvedValue({ cancelled: false, alreadyEnded: true })
  try {
    setLocalePreference('zh-CN')
    await harness.render(<LocalizationProvider><VoiceCallSlot sessionId="session" /><VoiceCallEntry mobileOwnerId="test-owner" eligible reachable deviceId="phone-host" sessionId="session" send={vi.fn()}
      mobileState={{ idle: false, waiting: false, activeTurnId: 'session:1', queued: [{ id: 'next' }] }} /></LocalizationProvider>)
    await act(async () => { await callButton().click() })
    await startCall()
    const realtime = mocks.connect.mock.calls[0]![0].realtime!
    const result = await realtime.cancel('request', 'session:1')
    expect(result.message).toBe('委托的任务已经结束，未发出停止请求。')
    expect(mocks.cancelSessionTurn).toHaveBeenCalledExactlyOnceWith('phone-host', 'session', 'session:1')
    expect(mocks.changeSessionQueue).not.toHaveBeenCalled()
  } finally {
    harness.cleanup()
  }
})

it('starts only from the dialog, with the mode of the last call selected', async () => {
  const harness = createReactHarness()
  const render = (id: string) => harness.render(<LocalizationProvider>
    <VoiceCallSlot sessionId={id} />
    <VoiceCallEntry mobileOwnerId="test-owner" key={id} panel={harness.container} eligible reachable deviceId="phone-host" sessionId={id} send={vi.fn()} />
  </LocalizationProvider>)
  const dial = () => act(async () => { await callButton().click() })
  const chosen = (name: RegExp) => expect.element(page.getByRole('radio', { name })).toHaveAttribute('aria-checked', 'true')
  try {
    setLocalePreference('zh-CN')
    await render('first')
    await dial()
    await chosen(/普通模式/)
    await act(async () => { await page.getByRole('radio', { name: /实时模式/ }).click() })
    await act(async () => { await page.getByRole('button', { name: '关闭' }).click() })
    expect(readCallDefaults('test-owner').mode).toBeNull()
    expect(mocks.connect).not.toHaveBeenCalled()
    await dial()
    await chosen(/普通模式/)
    await act(async () => { await page.getByRole('radio', { name: /实时模式/ }).click() })
    await startCall()
    expect(mocks.connect.mock.calls[0]![0].realtime).toBeDefined()
    await render('second')
    await dial()
    await chosen(/实时模式/)
    expect(mocks.connect).toHaveBeenCalledOnce()
    await act(async () => { await page.getByRole('radio', { name: /普通模式/ }).click() })
    await startCall()
    expect(mocks.connect.mock.calls[1]![0].realtime).toBeUndefined()
    expect(readCallDefaults('test-owner').mode).toBe('single')
  } finally {
    harness.cleanup()
  }
})

it('says what the other side is doing, and for how long the call has run', async () => {
  const harness = createReactHarness()
  try {
    setLocalePreference('zh-CN')
    mocks.realtime = false
    await harness.render(<LocalizationProvider>
      <VoiceCallSlot sessionId="session" />
      <VoiceCallEntry mobileOwnerId="test-owner" panel={harness.container} eligible reachable deviceId="host" sessionId="session" send={vi.fn()} />
    </LocalizationProvider>)
    await act(async () => { await callButton().click() })
    await startCall()
    const { activity } = mocks.connect.mock.calls[0]![0]
    const bar = document.querySelector<HTMLElement>('[data-voice-call-doing]')!
    for (const [doing, words] of [['listening', '正在听'], ['thinking', '正在想'], ['speaking', '正在说']] as const) {
      act(() => activity(0, doing))
      expect(bar.textContent).toBe(`${words}0:00`)
    }
    await expect.element(page.getByRole('button', { name: '挂断' })).toBeVisible()
    expect([...bar.closest('section')!.querySelectorAll('button')].map(button => button.ariaLabel)).toEqual(['静音', '挂断'])
    act(() => activity(0, 'listening'))
    await act(async () => { await page.getByRole('button', { name: '静音' }).click() })
    expect(bar.textContent).toBe('麦克风已静音0:00')
  } finally {
    harness.cleanup()
  }
})

it('ignores invalid persisted defaults', () => {
  localStorage.setItem('gugu.agentVoiceCall.defaults.test-owner', JSON.stringify({
    mode: 'invalid', preferences: { speaker: 'unknown', rate: 200 },
  }))
  expect(readCallDefaults('test-owner')).toEqual({
    mode: null, preferences: { speaker: 'default', rate: 0 },
  })
})

it('offers a retry in standard mode after a live connection failed', async () => {
  const harness = createReactHarness()
  try {
    setLocalePreference('zh-CN')
    saveCallDefaults('test-owner', { mode: 'dual' })
    await harness.render(<LocalizationProvider>
      <VoiceCallSlot sessionId="session" />
      <VoiceCallEntry mobileOwnerId="test-owner" panel={harness.container} eligible reachable deviceId="host" sessionId="session" send={vi.fn()} />
    </LocalizationProvider>)
    await act(async () => { await callButton().click() })
    await startCall()
    const first = mocks.connect.mock.calls[0]![0]
    act(() => { first.error('realtimeFailed'); first.closed() })
    await act(async () => { await page.getByText('用普通模式重试').click() })
    expect(mocks.connect).toHaveBeenCalledOnce()
    await startCall()
    expect(mocks.connect.mock.calls[1]![0].realtime).toBeUndefined()
  } finally {
    harness.cleanup()
  }
})

it.each(['zh-CN', 'en-US'] as const)('keeps the live rate and checkmark visible on a 360px phone at 1.25 scale in %s', async locale => {
  const harness = createReactHarness()
  const root = document.documentElement
  const previous = root.style.getPropertyValue('--text-scale')
  const phone = root.hasAttribute('data-phone-shell')
  const size = { width: window.innerWidth, height: window.innerHeight }
  const zh = locale === 'zh-CN'
  const check = async () => {
    await document.fonts.ready
    const selected = document.querySelector<HTMLElement>('[role=radio][aria-checked=true]')!
    const hint = selected.querySelector<HTMLElement>('span > span:last-child')!
    const range = document.createRange()
    range.selectNodeContents(hint)
    const text = range.getBoundingClientRect()
    const mark = selected.querySelector('svg')!.getBoundingClientRect()
    expect(hint.textContent).toBe(zh ? '随时插话，约 2–5 倍计费' : 'Interrupt anytime, about 2–5× rate')
    expect(getComputedStyle(hint).fontSize).toBe('15px')
    expect(range.getClientRects()).toHaveLength(1)
    const panel = selected.closest('[role=dialog]')!
    expect(selected.getBoundingClientRect().right).toBeLessThanOrEqual(panel.getBoundingClientRect().right + 1)
    expect(text.left).toBeGreaterThanOrEqual(0)
    expect(text.right).toBeLessThanOrEqual(mark.left)
    expect(mark.right).toBeLessThanOrEqual(Math.min(360, selected.getBoundingClientRect().right))
  }
  try {
    await page.viewport(360, 720)
    root.setAttribute('data-phone-shell', '')
    root.style.setProperty('--text-scale', '1.25')
    setLocalePreference(locale)
    await harness.render(<LocalizationProvider>
      <VoiceCallSlot sessionId="test-rate" />
      <VoiceCallEntry mobileOwnerId="test-owner" panel={harness.container} eligible reachable deviceId="phone-host" sessionId="test-rate" send={vi.fn()} />
    </LocalizationProvider>)
    await act(async () => { await callButton().click() })
    await act(async () => { await page.getByRole('radio', { name: zh ? /实时模式/ : /Live/ }).click() })
    await check()
  } finally {
    harness.cleanup()
    root.style.setProperty('--text-scale', previous)
    if (!phone) root.removeAttribute('data-phone-shell')
    await page.viewport(size.width, size.height)
    setLocalePreference('zh-CN')
  }
})
