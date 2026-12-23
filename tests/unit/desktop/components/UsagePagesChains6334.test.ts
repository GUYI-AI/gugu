// @vitest-environment jsdom
// #986 合并用量与活跃,保留 #6334 的来源区分与独立失败状态。
// 各页取数失败各自说「取不到」,❌ 画成 0;「活跃」页把 token 分成咕咕模型与自己账号(BYOK)两格。
import { act, createElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CreditUsageDay, UsageDay } from '../../../../packages/core/src/shared/usage/dailyUsage'
import { createNode, createReactHarness, renderWithAppProviders } from '../../../support/testHarness'
import type { Loadable, UsageData } from '../../../../apps/desktop/src/components/usage/useUsageData'
import { localDay } from '../../../../apps/desktop/src/lib/usage/derive'

const state = vi.hoisted(() => ({
  activity: null as unknown as UsageData,
  credits: { status: 'loading' } as Loadable<CreditUsageDay[]>,
  accountUsage: [] as UsageDay[],
  selectedUsage: [] as UsageDay[],
}))
vi.mock('../../../../apps/desktop/node_modules/@visactor/react-vchart', () => ({ VChart: () => null }))
vi.mock('../../../../apps/desktop/src/components/usage/useUsageData', () => ({
  useUsageData: ({ deviceId }: { deviceId: string | null }) => deviceId
    ? { ...state.activity, usage: { status: 'ready', value: state.selectedUsage } }
    : state.activity,
  useCreditData: () => ({ today: localDay(new Date()), credits: state.credits, usage: { status: 'ready', value: state.accountUsage } }),
}))
// 余额/会员/明细各自取数,与这里要钉的汇总链路无关 —— 积分段内部的取数换成空壳。
vi.mock('../../../../apps/desktop/src/components/usage/UsageCredits', () => ({
  UsageCredits: ({ credits, range }: { credits: Loadable<CreditUsageDay[]>; range: { days: number } }) =>
    createElement('div', { 'data-testid': 'credit-probe' }, `${credits.status === 'error' ? 'credits-error' : credits.status === 'ready' ? 'credits-ready' : 'credits-loading'}|${range.days}`),
}))

import { ActivitySection } from '../../../../apps/desktop/src/components/usage/ActivitySection'
import { UsageSection } from '../../../../apps/desktop/src/components/usage/UsageSection'

const today = localDay(new Date())
const usageDay = (over: Partial<UsageDay>): UsageDay => ({
  day: today, engine: 'claude', sessions: 0, runSeconds: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0,
  cacheWriteTokens: 0, models: {}, guguModels: {}, byokModels: {}, hours: Array.from({ length: 24 }, () => 0),
  parallelSeconds: 0, peakConcurrency: 0, ...over,
})
const activity = (over: Partial<UsageData>): UsageData => ({
  today, usage: { status: 'loading' }, previousYear: null, devices: [], syncing: false, syncError: null, ...over,
})

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })
async function render(component: () => unknown) {
  const harness = createReactHarness()
  await renderWithAppProviders(harness, createNode(component as never, {}), { auth: { id: 'u1', email: 'u@e.com', nickname: 'U' } })
  await flush()
  return harness
}
const renderActivity = () => createNode(ActivitySection, { preset: '30d' })
const tile = (key: string) => document.querySelector(`[data-testid="usage-tile-${key}"]`)?.textContent ?? ''

describe('#6334「活跃」页', () => {
  beforeEach(() => { state.activity = activity({}) })

  it('shows cache hit in the last engine column, without treating unsupported or absent input as zero', async () => {
    state.activity = activity({ usage: { status: 'ready', value: [
      usageDay({ engine: 'claude', inputTokens: 100, cacheReadTokens: 800, cacheWriteTokens: 100 }),
      usageDay({ engine: 'codex', inputTokens: 100 }),
      usageDay({ engine: 'opencode', sessions: 1 }),
    ] } })
    const harness = await render(renderActivity)
    try {
      expect(document.querySelector('[data-testid="usage-cache-hit-claude"]')?.textContent).toBe('80%')
      expect(document.querySelector('[data-testid="usage-cache-hit-codex"]')?.textContent).toBe('0%')
      expect(document.querySelector('[data-testid="usage-cache-hit-opencode"]')?.textContent).toBe('—')
      expect(document.querySelector('[data-testid="usage-engines"] thead th:last-child')?.textContent).toBe('缓存命中')
      expect(document.querySelectorAll('[data-testid^="usage-metric-"]')).toHaveLength(2)
    } finally { harness.cleanup() }
  })

  it('uses the same six engine columns and weights cache across incoming device rows', async () => {
    state.activity = activity({ usage: { status: 'ready', value: [
      usageDay({ engine: 'antigravity', inputTokens: 80, cacheReadTokens: 20, outputTokens: 12,
        models: { unknown: 112 }, byokModels: { unknown: 112 } }),
      usageDay({ engine: 'antigravity', inputTokens: 20, cacheReadTokens: 5,
        models: { unknown: 25 }, guguModels: { unknown: 25 } }),
      usageDay({ engine: 'opencode', inputTokens: 10, cacheReadTokens: 10, outputTokens: 2,
        models: { unknown: 22 }, byokModels: { unknown: 22 } }),
    ] } })
    const harness = await render(renderActivity)
    try {
      const cells = (engine: string) => Array.from(document.querySelectorAll('[data-testid="usage-engine-' + engine + '"] td'),
        cell => cell.textContent)
      expect(cells('antigravity')).toHaveLength(6)
      expect(cells('antigravity').slice(2, 4)).toEqual(['25', '112'])
      expect(cells('antigravity')[5]).toBe('20%')
      expect(cells('opencode').slice(2, 4)).toEqual(['—', '22'])
      expect(cells('opencode')[5]).toBe('50%')
    } finally { harness.cleanup() }
  })

  it('switches the existing model card to weighted cache average and restores its source filter on return', async () => {
    state.activity = activity({ usage: { status: 'ready', value: [
      usageDay({ engine: 'claude', inputTokens: 90, cacheReadTokens: 10 }),
      usageDay({ engine: 'codex', cacheReadTokens: 900 }),
    ] } })
    const harness = await render(renderActivity)
    try {
      expect(document.querySelector('[data-testid="usage-source-byok"]')).not.toBeNull()
      await act(async () => (document.querySelector('[data-testid="usage-source-byok"]') as HTMLButtonElement).click())
      await act(async () => (document.querySelector('[data-testid="usage-model-tokens-cache"]') as HTMLButtonElement).click())
      const card = document.querySelector('[data-testid="usage-model-tokens"]')!
      expect(card.querySelector('.na-card-title')?.textContent).toContain('平均 91%')
      expect(document.querySelector('[data-testid="usage-source-byok"]')).toBeNull()
      await act(async () => (document.querySelector('[data-testid="usage-model-tokens-trend"]') as HTMLButtonElement).click())
      expect(document.querySelector('[data-testid="usage-source-byok"]')?.getAttribute('aria-pressed')).toBe('true')
      expect(card.querySelector('.na-card-title')?.textContent).not.toContain('平均')
    } finally { harness.cleanup() }
  })

  it('token 分两格:咕咕模型与自己账号,各按来源求和', async () => {
    state.activity = activity({ usage: { status: 'ready', value: [usageDay({
      sessions: 2, inputTokens: 1500, models: { a: 1500 }, guguModels: { a: 1000 }, byokModels: { a: 500 },
    })] } })
    const harness = await render(renderActivity)
    try {
      expect(tile('gugu-tokens')).toContain('1000')
      expect(tile('byok-tokens')).toContain('500')
      expect(tile('sessions')).toContain('2')
    } finally { harness.cleanup() }
  })

  it('汇总挂了 → 格子写「暂不可用」,热力图不画成全灰', async () => {
    state.activity = activity({ usage: { status: 'error', error: 'rpc down' } })
    const harness = await render(renderActivity)
    try {
      expect(tile('sessions')).toContain('暂不可用')
      expect(tile('gugu-tokens')).toContain('暂不可用')
      expect(document.querySelector('[data-testid="usage-heatmap-grid"]')).toBeNull()
    } finally { harness.cleanup() }
  })

  it('还在路上 → 占位,❌ 先画一张全灰的热力图', async () => {
    const harness = await render(renderActivity)
    try {
      expect(document.querySelector('[data-testid="usage-heatmap-grid"]')).toBeNull()
      expect(document.querySelector('[data-testid="usage-loading"]')).not.toBeNull()
    } finally { harness.cleanup() }
  })

  it('不含积分:积分那一段在「用量」页', async () => {
    state.activity = activity({ usage: { status: 'ready', value: [] } })
    const harness = await render(renderActivity)
    try {
      expect(document.body.textContent).not.toContain('credits-')
      expect(document.querySelector('[data-testid="usage-tile-credits"]')).toBeNull()
    } finally { harness.cleanup() }
  })
})

describe('#6334「用量」页', () => {
  it('#986 活跃紧接时间段，排在消耗和日志前面', async () => {
    state.activity = activity({ usage: { status: 'ready', value: [] } })
    state.credits = { status: 'ready', value: [] }
    const harness = await render(UsageSection)
    try {
      const root = document.querySelector('[data-testid="usage-section"]')!
      expect(root.children[1].querySelector('[data-testid="usage-tile-sessions"]')).not.toBeNull()
      const credit = root.querySelector('[data-testid="credit-probe"]')!
      expect(root.children[1].compareDocumentPosition(credit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    } finally { harness.cleanup() }
  })

  beforeEach(() => {
    state.activity = activity({ usage: { status: 'ready', value: [] } })
    state.accountUsage = []
    state.selectedUsage = []
  })
  it('recomputes the cache average when the shared page range changes', async () => {
    const old = new Date(); old.setDate(old.getDate() - 10)
    state.activity = activity({ usage: { status: 'ready', value: [
      usageDay({ inputTokens: 100, cacheReadTokens: 900 }),
      usageDay({ day: localDay(old), inputTokens: 900, cacheReadTokens: 100 }),
    ] } })
    const harness = await render(UsageSection)
    try {
      await act(async () => (document.querySelector('[data-testid="usage-model-tokens-cache"]') as HTMLButtonElement).click())
      const title = () => document.querySelector('[data-testid="usage-model-tokens"] .na-card-title')?.textContent
      expect(title()).toContain('平均 50%')
      await act(async () => (document.querySelector('[data-testid="usage-range-7d"]') as HTMLButtonElement).click())
      expect(title()).toContain('平均 90%')
      expect(document.querySelector('[data-testid="usage-cache-hit-claude"]')?.textContent).toBe('90%')
    } finally { harness.cleanup() }
  })
  it('积分那条链路原样交给积分段(挂了由它自己说取不到)', async () => {
    state.credits = { status: 'error', error: 'billing down' }
    const harness = await render(UsageSection)
    try {
      expect(document.body.textContent).toContain('credits-error')
      expect(document.querySelector('[data-testid="usage-tile-sessions"]')).not.toBeNull()
    } finally { harness.cleanup() }
  })

  it('#986 共用一套时间段，同时改变积分与活跃统计', async () => {
    const old = new Date(); old.setDate(old.getDate() - 10)
    state.accountUsage = [usageDay({ sessions: 2, guguModels: { a: 1000 } }), usageDay({ day: localDay(old), sessions: 3, guguModels: { a: 500 } })]
    state.activity = activity({ usage: { status: 'ready', value: state.accountUsage } })
    const harness = await render(UsageSection)
    try {
      expect(document.querySelectorAll('[data-testid^="usage-range-"]')).toHaveLength(4)
      expect(tile('sessions')).toContain('5')
      expect(document.querySelector('[data-testid="credit-probe"]')?.textContent).toContain('|30')
      await act(async () => (document.querySelector('[data-testid="usage-range-7d"]') as HTMLButtonElement).click())
      expect(tile('sessions')).toContain('2')
      expect(document.querySelector('[data-testid="credit-probe"]')?.textContent).toContain('|7')
    } finally { harness.cleanup() }
  })

  it('#986 活跃设备筛选不改变账户积分统计', async () => {
    state.accountUsage = [usageDay({ sessions: 5, guguModels: { a: 1000 } })]
    state.selectedUsage = [usageDay({ sessions: 1, guguModels: { a: 100 } })]
    state.activity = activity({ usage: { status: 'ready', value: state.accountUsage }, devices: [{ deviceId: 'a' }, { deviceId: 'b' }] as UsageData['devices'] })
    const harness = await render(UsageSection)
    try {
      const filter = document.querySelector('[data-testid="usage-device-filter"]') as HTMLSelectElement
      expect(filter).not.toBeNull()
      await act(async () => { filter.value = 'a'; filter.dispatchEvent(new Event('change', { bubbles: true })) })
      expect(tile('sessions')).toContain('1')
      expect(tile('gugu-tokens')).toContain('100')
      expect(document.querySelector('[data-testid="credit-probe"]')?.textContent).toContain('|30')
    } finally { harness.cleanup() }
  })
})
