// @vitest-environment jsdom
// 「正在生成名称…」最多显示十秒,到点退回序号名 —— 哪怕定时器触发时服务器时钟的读数还差一点没到。
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNode, createReactHarness } from '../../../support/testHarness'

const clock = vi.hoisted(() => ({ now: 0 }))
vi.mock('@gugu/core/shared/serverClock', () => ({ serverNow: () => clock.now }))
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key }),
}))

const { useShownAgentName } = await import('../../../../apps/desktop/src/hooks/useShownAgentName')
const { AGENT_NAMING_WINDOW_MS } = await import('@gugu/core/shared/agentDefaultName')

const CREATED = Date.parse('2026-12-05T12:37:33Z')
let harness = createReactHarness()
let shown = ''
function Probe({ name }: { name: string }) {
  shown = useShownAgentName({ name, agentType: 'codex', createdAt: CREATED })
  return null
}

beforeEach(() => {
  vi.useFakeTimers()
  clock.now = CREATED
  harness = createReactHarness()
})
afterEach(() => {
  harness.cleanup()
  vi.useRealTimers()
})

/** The timers run on their own (monotonic) clock; `lag` is how far the server-clock reading falls behind it meanwhile. */
async function elapse(ms: number, lag = 0) {
  clock.now += ms - lag
  await act(async () => { vi.advanceTimersByTime(ms) })
}

describe('agent naming placeholder', () => {
  it('shows the default name at 10 seconds and accepts a generated name at 12 seconds', async () => {
    await harness.render(createNode(Probe, { name: 'Codex 2' }))
    expect(shown).toBe('agentName.naming')
    await elapse(9_999)
    expect(shown).toBe('agentName.naming')
    await elapse(1)
    expect(shown).toBe('Codex 2')
    await elapse(2_000)
    await harness.render(createNode(Probe, { name: '登录跳转' }))
    expect(shown).toBe('登录跳转')
  })

  it('a timer that fires while the server clock is still short of the deadline arms again instead of sticking', async () => {
    await harness.render(createNode(Probe, { name: 'Codex 2' }))
    // The wall clock was set back 2 s (a clock sync stepping it back) while the timer waited: it fires 2 s early on the server clock.
    await elapse(AGENT_NAMING_WINDOW_MS, 2_000)
    expect(shown).toBe('agentName.naming')
    await elapse(2_000)
    expect(shown).toBe('Codex 2')
  })

  it('a name that is not a default name never shows the placeholder', async () => {
    await harness.render(createNode(Probe, { name: '社区咖啡店起名' }))
    expect(shown).toBe('社区咖啡店起名')
  })
})
