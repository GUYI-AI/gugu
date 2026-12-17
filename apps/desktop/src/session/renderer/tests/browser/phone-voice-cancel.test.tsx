import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { VoiceCallEntry } from '@renderer/features/sessions/voice-call/voice-call-control'
import type { AgentVoiceCall } from '@renderer/features/sessions/voice-call/voice-call'
import { LocalizationProvider, setLocalePreference } from '@/i18n'

import { readCallDefaults, saveCallDefaults } from '@renderer/features/sessions/voice-call/call-settings'

afterEach(() => {
  localStorage.removeItem('gugu.agentVoiceCall.defaults.')
  mocks.connect.mockClear()
})

const mocks = vi.hoisted(() => ({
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
  ...await original<typeof import('@/lib/replica')>(), useReplica: () => true, valueOf: () => true,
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
  saveCallDefaults('', { dualNoticeAccepted: true })
  mocks.cancelSessionTurn.mockResolvedValue({ cancelled: false, alreadyEnded: true })
  try {
    setLocalePreference('zh-CN')
    await harness.render(<LocalizationProvider><VoiceCallEntry eligible deviceId="phone-host" sessionId="session" send={vi.fn()}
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

it('only starts after confirmation, remembers dual consent and uses the saved mode after remount', async () => {
  const harness = createReactHarness()
  const render = (id: string) => harness.render(<LocalizationProvider>
    <VoiceCallEntry key={id} panel={harness.container} eligible deviceId="phone-host" sessionId={id} send={vi.fn()} />
  </LocalizationProvider>)
  const dial = () => act(async () => { await page.getByTestId('phone-voice-call').click() })
  try {
    setLocalePreference('zh-CN')
    await render('first')
    await dial()
    await expect.element(page.getByText('开始语音通话？')).toBeVisible()
    expect(mocks.connect).not.toHaveBeenCalled()
    await act(async () => { await page.getByRole('button', { name: '关闭' }).click() })
    expect(readCallDefaults('').dualNoticeAccepted).toBe(false)
    expect(mocks.connect).not.toHaveBeenCalled()
    await dial()
    await act(async () => { await page.getByRole('button', { name: '开始通话' }).click() })
    expect(mocks.connect.mock.calls[0]![0].realtime).toBeDefined()
    await render('second')
    await dial()
    expect(mocks.connect.mock.calls[1]![0].realtime).toBeDefined()
    await act(async () => { await page.getByRole('button', { name: '语音设置' }).click() })
    await act(async () => { await page.getByRole('button', { name: '单脑' }).click() })
    expect(readCallDefaults('').mode).toBe('single')
    saveCallDefaults('', { preferences: { speaker: 'vivi', rate: 15 } })
    await render('third')
    await dial()
    expect(mocks.connect.mock.calls[2]![0].realtime).toBeUndefined()
    await expect.element(page.getByRole('status')).toHaveTextContent('通话中 · 豆包语音')
    expect(readCallDefaults('').preferences).toEqual({ speaker: 'vivi', rate: 15 })
    expect(readCallDefaults('other').dualNoticeAccepted).toBe(false)
  } finally {
    harness.cleanup()
  }
})
