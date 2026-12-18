import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { VoiceCallEntry } from '@renderer/features/sessions/voice-call/voice-call-control'
import type { AgentVoiceCall } from '@renderer/features/sessions/voice-call/voice-call'
import { LocalizationProvider, setLocalePreference } from '@/i18n'

import { readCallDefaults, saveCallDefaults } from '@renderer/features/sessions/voice-call/call-settings'

afterEach(() => {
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
vi.mock('@/lib/replica', async original => ({
  ...await original<typeof import('@/lib/replica')>(), useReplica: (spec: { name: string }) =>
    spec.name === 'realtimeAgentVoiceCallAvailability' ? mocks.realtime : true, valueOf: (value: boolean) => value,
}))
vi.mock('@renderer/features/sessions/voice-call/voice-call', () => ({
  AgentVoiceCall: class {
    constructor(options: ConstructorParameters<typeof AgentVoiceCall>[0]) { mocks.connect(options) }
    setPreferences() {}
    async start() {}
    close() {}
  },
}))

it('reports an already-ended mobile delegation without retrying Stop or removing the next prompt', async () => {
  const harness = createReactHarness()
  saveCallDefaults('test-owner', { noticeAccepted: true, mode: 'dual' })
  mocks.cancelSessionTurn.mockResolvedValue({ cancelled: false, alreadyEnded: true })
  try {
    setLocalePreference('zh-CN')
    await harness.render(<LocalizationProvider><VoiceCallEntry mobileOwnerId="test-owner" eligible deviceId="phone-host" sessionId="session" send={vi.fn()}
      mobileState={{ idle: false, waiting: false, activeTurnId: 'session:1', queued: [{ id: 'next' }] }} /></LocalizationProvider>)
    await act(async () => { await page.getByTestId('phone-voice-call').click() })
    const realtime = mocks.connect.mock.calls[0]![0].realtime!
    const result = await realtime.cancel('request', 'session:1')
    expect(result.message).toBe('委托的任务已经结束，未发出停止请求。')
    expect(mocks.cancelSessionTurn).toHaveBeenCalledExactlyOnceWith('phone-host', 'session', 'session:1')
    expect(mocks.changeSessionQueue).not.toHaveBeenCalled()
  } finally {
    harness.cleanup()
  }
})

it('only starts after confirmation, remembers consent and uses the saved mode after remount', async () => {
  const harness = createReactHarness()
  const render = (id: string) => harness.render(<LocalizationProvider>
    <VoiceCallEntry mobileOwnerId="test-owner" key={id} panel={harness.container} eligible deviceId="phone-host" sessionId={id} send={vi.fn()} />
  </LocalizationProvider>)
  const dial = () => act(async () => { await page.getByTestId('phone-voice-call').click() })
  try {
    setLocalePreference('zh-CN')
    await render('first')
    await dial()
    await expect.element(page.getByText('开始语音通话？')).toBeVisible()
    expect(mocks.connect).not.toHaveBeenCalled()
    await act(async () => { await page.getByRole('button', { name: '关闭' }).click() })
    expect(readCallDefaults('test-owner').noticeAccepted).toBe(false)
    expect(mocks.connect).not.toHaveBeenCalled()
    await dial()
    await expect.element(page.getByRole('button', { name: '开始通话' })).toBeDisabled()
    expect(document.querySelector('[role=radio][aria-checked=true]')).toBeNull()
    await act(async () => { await page.getByRole('radio', { name: /实时模式/ }).click() })
    await act(async () => { await page.getByRole('button', { name: '开始通话' }).click() })
    expect(mocks.connect.mock.calls[0]![0].realtime).toBeDefined()
    await render('second')
    await dial()
    expect(mocks.connect.mock.calls[1]![0].realtime).toBeDefined()
    await act(async () => { await page.getByRole('button', { name: '语音设置' }).click() })
    await act(async () => { await page.getByRole('radio', { name: /普通模式/ }).click() })
    expect(readCallDefaults('test-owner').mode).toBe('single')
    await act(async () => { await page.getByRole('button', { name: '音色 默认' }).click() })
    await act(async () => { await page.getByText('Vivi 2.0').click() })
    harness.container.querySelector<HTMLInputElement>('input[type=range]')!.focus()
    await act(async () => { await userEvent.keyboard('{ArrowRight}{ArrowRight}{ArrowRight}') })
    await render('third')
    await dial()
    expect(mocks.connect.mock.calls[2]![0].realtime).toBeUndefined()
    await expect.element(page.getByRole('status')).toHaveTextContent('通话中 · 豆包语音')
    expect(readCallDefaults('test-owner').preferences).toEqual({ speaker: 'vivi', rate: 15 })
    expect(readCallDefaults('other').noticeAccepted).toBe(false)
  } finally {
    harness.cleanup()
  }
})

it('ignores invalid persisted defaults', () => {
  localStorage.setItem('gugu.agentVoiceCall.defaults.test-owner', JSON.stringify({
    mode: 'invalid', noticeAccepted: 'false', preferences: { speaker: 'unknown', rate: 200 },
  }))
  expect(readCallDefaults('test-owner')).toEqual({
    mode: null, noticeAccepted: false, preferences: { speaker: 'default', rate: 0 },
  })
})

it.each([true, false])('requires first-call consent for single mode (realtime available: %s)', async realtime => {
  const harness = createReactHarness()
  mocks.realtime = realtime
  const render = (owner?: string) => harness.render(<LocalizationProvider>
    <VoiceCallEntry mobileOwnerId={owner} eligible deviceId="host" sessionId="session" send={vi.fn()} />
  </LocalizationProvider>)
  try {
    setLocalePreference('zh-CN')
    await render()
    expect(harness.container.querySelector('[data-voice-call-entry]')).toBeNull()
    await render('test-owner')
    await act(async () => { await page.getByTestId('phone-voice-call').click() })
    expect(mocks.connect).not.toHaveBeenCalled()
    if (realtime) await act(async () => { await page.getByRole('radio', { name: /普通模式/ }).click() })
    else expect(document.querySelector('[role=radio]')).toBeNull()
    await act(async () => { await page.getByRole('button', { name: '开始通话' }).click() })
    expect(mocks.connect).toHaveBeenCalledOnce()
    expect(mocks.connect.mock.calls[0]![0].realtime).toBeUndefined()
    expect(readCallDefaults('test-owner').mode).toBe(realtime ? 'single' : null)
    await render('other')
    await act(async () => { await page.getByTestId('phone-voice-call').click() })
    await expect.element(page.getByText('开始语音通话？')).toBeVisible()
    if (!realtime) {
      mocks.realtime = true
      await render('test-owner')
      await act(async () => { await page.getByTestId('phone-voice-call').click() })
      await expect.element(page.getByRole('button', { name: '开始通话' })).toBeDisabled()
      await expect.element(page.getByRole('radio', { name: /实时模式/ })).toBeVisible()
    }
    expect(mocks.connect).toHaveBeenCalledOnce()
  } finally {
    harness.cleanup()
  }
})

it('checks consent again on a single-mode retry when the saved acknowledgement is gone', async () => {
  const harness = createReactHarness()
  try {
    setLocalePreference('zh-CN')
    saveCallDefaults('test-owner', { noticeAccepted: true, mode: 'dual' })
    await harness.render(<LocalizationProvider>
      <VoiceCallEntry mobileOwnerId="test-owner" panel={harness.container} eligible deviceId="host" sessionId="session" send={vi.fn()} />
    </LocalizationProvider>)
    await act(async () => { await page.getByTestId('phone-voice-call').click() })
    const first = mocks.connect.mock.calls[0]![0]
    act(() => { first.error('realtimeFailed'); first.closed() })
    localStorage.removeItem('gugu.agentVoiceCall.defaults.test-owner')
    await act(async () => { await page.getByText('本次用普通模式重试').click() })
    expect(mocks.connect).toHaveBeenCalledOnce()
    await act(async () => { await page.getByRole('button', { name: '开始通话' }).click() })
    expect(mocks.connect.mock.calls[1]![0].realtime).toBeUndefined()
    expect(readCallDefaults('test-owner').mode).toBeNull()
  } finally {
    harness.cleanup()
  }
})
