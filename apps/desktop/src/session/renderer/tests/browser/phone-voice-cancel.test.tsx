import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { VoiceCallEntry } from '@renderer/features/sessions/voice-call/voice-call-control'
import type { AgentVoiceCall } from '@renderer/features/sessions/voice-call/voice-call'
import { LocalizationProvider, setLocalePreference } from '@/i18n'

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
    async start() {}
    close() {}
  },
}))

it('reports an already-ended mobile delegation without retrying Stop or removing the next prompt', async () => {
  const harness = createReactHarness()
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
