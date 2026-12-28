import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { QueryClientProvider } from '@tanstack/react-query'
import { followRendererSession, queryClient } from '@/lib/replica'
import { setLocalePreference } from '@/i18n'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { subscriptionUsage } from '@renderer/features/settings/subscriptions/subscription-queries'
import { SubscriptionModelQuota } from '@/components/settings/SubscriptionModelQuota'
import { SettingsRow } from '@/components/settings/SettingsPrimitives'
import { Hint } from '@/components/ui/Tooltip'
import { Sheet } from '@/components/ui/Sheet'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@renderer/index.css'

const upcoming = vi.hoisted(() => ({ short: Date.now() + 3_600_000, week: Date.now() + 86_400_000 }))
const control = vi.hoisted(() => ({ fiveHours: true, unavailable: false, monthOnly: false, reads: [] as string[], reading: null as unknown }))
vi.mock('@renderer/lib/agent-config/runtime-client', () => ({
  getAgentConfigRuntimeClient: async () => ({
    readSubscriptionUsage: async ({ connectionId }: { connectionId: string }) => {
      control.reads.push(connectionId)
      return { success: true, data: control.reading ? control.reading : control.unavailable
        ? { kind: 'unavailable', reason: 'not-signed-in', readAt: 1_790_000_000_000 }
        : control.monthOnly ? { kind: 'windows', readAt: 1_790_000_000_000, windows: [{ windowMinutes: 43_200, usedPercent: 1 }] }
        : { kind: 'windows', readAt: 1_790_000_000_000, windows: [
          ...(control.fiveHours ? [{ windowMinutes: 300, usedPercent: 20, resetsAt: upcoming.short }] : []),
          { windowMinutes: 10_080, usedPercent: 40, resetsAt: upcoming.week },
        ] } }
    },
  }),
}))

let host: HTMLDivElement
let root: Root
followRendererSession('SIGNED_IN', 'reader')
beforeEach(async () => {
  queryClient.clear()
  Object.assign(control, { fiveHours: true, unavailable: false, monthOnly: false, reads: [], reading: null })
  await setLocalePreference('zh-CN')
  document.documentElement.dataset.theme = 'light'
  host = document.createElement('div')
  host.style.cssText = 'padding:80px;width:700px'
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => { root.unmount(); host.remove(); queryClient.clear(); delete document.documentElement.dataset.theme })
function render(enabled = true, provider: 'claude' | 'codex' | 'antigravity' = 'claude', account: string | null = 'Test account', asRow = false) {
  root.render(<QueryClientProvider client={queryClient}><SessionLocalizationProvider>
    <div data-quota-mounted><SubscriptionModelQuota machine={null} provider={provider} connectionId="saved-account" account={account ?? undefined} enabled={enabled}>
      {asRow ? (quota => <div data-row>{quota}</div>) : undefined}</SubscriptionModelQuota></div>
  </SessionLocalizationProvider></QueryClientProvider>)
}

it.each(['light', 'dark'])('keeps the quota card padding separate from plain hints in %s mode', async theme => {
  document.documentElement.dataset.theme = theme
  root.render(<Hint label="Details"><button>Help</button></Hint>)
  const popup = () => document.querySelector<HTMLElement>('[data-slot="tooltip-popup"][data-open]')
  await userEvent.hover(page.getByRole('button', { name: 'Help' }))
  await until('the plain hint opens', () => popup()?.textContent === 'Details')
  expect(getComputedStyle(popup()!).padding).toBe('6px 8px')
  render(true, 'codex')
  await userEvent.hover(page.getByTestId('model-quota-saved-account'))
  await until('the quota card opens', () => popup()?.classList.contains('gg-model-quota-popup') === true)
  expect(getComputedStyle(popup()!).padding).toBe('16px')
})

it('shows real independent windows and their original update/reset times on hover', async () => {
  render()
  await until('both real quota windows are shown', () => host.querySelectorAll('[role="meter"]').length === 2)
  expect(host.textContent).toContain('剩余 80%')
  expect(host.textContent).toContain('剩余 60%')
  expect(control.reads).toEqual(['saved-account'])
  await userEvent.hover(page.getByTestId('model-quota-saved-account'))
  // Base UI 1.6 Popup does not assign role="tooltip"; the shared wrapper owns this open-popup marker.
  const popup = () => document.querySelector<HTMLElement>('[data-slot="tooltip-popup"][data-open]')
  await until('the quota details open on hover', () => popup() !== null)
  const details = popup()!
  const resetDate = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  expect(Array.from(details.querySelectorAll('.gg-model-quota-detail-window'), window => ({
    label: window.querySelector('[role="meter"]')?.getAttribute('aria-label'),
    reset: window.querySelector('.gg-model-quota-reset')?.textContent,
  }))).toEqual([
    { label: '5 小时', reset: `${resetDate.format(upcoming.short)} 重置` },
    { label: '每周', reset: `${resetDate.format(upcoming.week)} 重置` },
  ])
  const updated = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(1_790_000_000_000)
  expect(details.querySelector('.gg-model-quota-updated')?.textContent).toBe(`${updated} 更新`)
  expect(details.textContent).toContain('Test account')
})

it.each(['zh-CN', 'en-US'] as const)('names short quota windows in minutes on the row and its meters (%s)', async locale => {
  await setLocalePreference(locale)
  control.reading = { kind: 'windows', readAt: Date.now(), windows: [1, 15, 59, 60].map(windowMinutes => ({ windowMinutes, usedPercent: 20 })) }
  render(true, 'codex')
  await until('all four plan windows are shown', () => host.querySelectorAll('[role="meter"]').length === 4)
  const labels = locale === 'zh-CN' ? ['1 分钟', '15 分钟', '59 分钟', '1 小时'] : ['1 minute', '15 minutes', '59 minutes', '1 hour']
  expect.soft(Array.from(host.querySelectorAll('.gg-model-quota-label'), label => label.textContent)).toEqual(labels)
  expect(Array.from(host.querySelectorAll('[role="meter"]'), meter => meter.getAttribute('aria-label'))).toEqual(labels)
})

it('draws a plan whose only window is 30 days (ChatGPT Free) instead of calling the reading a failure', async () => {
  control.monthOnly = true
  render(true, 'codex')
  await until('the 30-day window is drawn', () => host.querySelectorAll('[role="meter"]').length === 1)
  expect(host.querySelector('[role="meter"]')?.getAttribute('aria-label')).toBe('30 天')
  expect(host.textContent).toContain('剩余 99%')
  expect(host.querySelector('[data-testid="model-quota-failed"]')).toBeNull()
})

it('paints subscription details above the real Settings Sheet rather than only opening them in the DOM', async () => {
  await page.viewport(1280, 900)
  root.render(<QueryClientProvider client={queryClient}><SessionLocalizationProvider>
    <Sheet onClose={() => {}} zIndex="var(--z-settings)" ariaLabel="Settings" testId="quota-settings-sheet">
      <SubscriptionModelQuota machine={null} provider="claude" connectionId="saved-account" account="Test account" enabled>
        <SettingsRow title="Saved subscription" control={<span>使用中</span>} />
      </SubscriptionModelQuota>
    </Sheet>
  </SessionLocalizationProvider></QueryClientProvider>)
  await until('the Settings Sheet has finished opening', () => {
    const sheet = document.querySelector('[data-testid="quota-settings-sheet"]')
    return !!sheet && sheet.getAnimations().length === 0
  })
  await until('the saved subscription usage has loaded', () => subscriptionUsage.peek(null, 'claude', 'saved-account').state === 'value')
  await userEvent.hover(page.getByText('Saved subscription', { exact: true }))
  const popup = () => document.querySelector<HTMLElement>('[data-slot="tooltip-popup"][data-open]')
  await until('the subscription detail card opens', () => popup() !== null)
  const details = popup()!
  const layer = details.closest<HTMLElement>('[data-slot="tooltip-positioner"]')!
  const settings = document.querySelector<HTMLElement>('[data-testid="quota-settings-sheet"]')!.closest<HTMLElement>('.gg-sheet-viewport')!
  expect(Number(getComputedStyle(layer).zIndex)).toBeGreaterThan(Number(getComputedStyle(settings).zIndex))
  await until('the painted detail card is above Settings and receives hits', () => {
    const box = details.getBoundingClientRect()
    return box.width > 0 && box.height > 0 && getComputedStyle(details).opacity === '1'
      && details.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
  })
  expect(details.textContent).toContain('Test account')
  expect(details.querySelectorAll('.gg-model-quota-reset')).toHaveLength(2)
})

it('omits only the missing five-hour window instead of drawing a sample limit', async () => {
  control.fiveHours = false
  render()
  await until('the available weekly window is shown', () => host.querySelectorAll('[role="meter"]').length === 1)
  expect(host.textContent).not.toContain('5 小时')
  expect(host.textContent).toContain('每周')
  expect(host.textContent).not.toContain('剩余 0%')
})

it('does not draw quotas for an unavailable reading', async () => {
  control.unavailable = true
  render()
  await until('the unavailable account reading is committed', () => subscriptionUsage.peek(null, 'claude', 'saved-account').state === 'value')
  expect(host.querySelector('[role="meter"]')).toBeNull()
  expect(host.querySelector('[data-testid^="model-quota"]')).toBeNull()
})

it('does not request or show quotas for a disabled sign-in', async () => {
  render(false)
  await until('the disabled component has mounted', () => host.querySelector('[data-quota-mounted]') !== null)
  expect(control.reads).toEqual([])
  expect(host.querySelector('[role="meter"]')).toBeNull()
})

it('observes the shared usage cache without issuing a second reading', async () => {
  render()
  await until('the first reading reaches the settings row', () => host.textContent?.includes('剩余 60%') === true)
  subscriptionUsage.at(null, 'claude', 'saved-account').set({ kind: 'windows', readAt: 1_790_000_000_000, windows: [{ windowMinutes: 10_080, usedPercent: 75 }] })
  await until('a reading from the shared cache updates the same row', () => host.textContent?.includes('剩余 25%') === true)
  expect(control.reads).toEqual(['saved-account'])
})

it('uses the shared silver palette with theme-specific visible boundaries', async () => {
  render(true, 'codex')
  await until('the silver quota bar is visible', () => host.querySelector('.gg-model-quota-track > span') !== null)
  const bar = host.querySelector('.gg-model-quota-track > span')!
  expect(getComputedStyle(bar).getPropertyValue('--quota-fill')).toBe(getComputedStyle(document.documentElement).getPropertyValue('--usage-brand-codex-fill').trim())
  expect(getComputedStyle(bar).getPropertyValue('--quota-edge')).toBe(getComputedStyle(document.documentElement).getPropertyValue('--usage-brand-codex-edgeLight').trim())
  document.documentElement.dataset.theme = 'dark'
  expect(getComputedStyle(bar).getPropertyValue('--quota-edge')).toBe(getComputedStyle(document.documentElement).getPropertyValue('--usage-brand-codex-edgeDark').trim())
})

it('lists an Antigravity group Google did not report, and a disabled window, without a figure', async () => {
  control.reading = { kind: 'windows', readAt: Date.now(), account: 'user@example.com', windows: [
    { group: 'Gemini models', windowMinutes: 10_080, usedPercent: 100 },
    { group: 'Claude and GPT models', windowMinutes: 300, usedPercent: 0 },
  ], notReported: [{ group: 'Gemini models', windowMinutes: 300, disabled: true }, { group: 'Claude and GPT models', windowMinutes: 10_080 }] }
  render(true, 'antigravity', null)
  await until('the reported windows are shown', () => host.querySelectorAll('[role="meter"]').length === 2)
  await userEvent.hover(page.getByTestId('model-quota-saved-account'))
  const popup = () => document.querySelector<HTMLElement>('[data-slot="tooltip-popup"][data-open]')
  await until('the quota details open on hover', () => popup() !== null)
  const missing = Array.from(popup()!.querySelectorAll('[data-testid="model-quota-not-reported"]'), row => row.textContent)
  expect(missing).toEqual([expect.stringContaining('已停用'), expect.stringContaining('谷歌未报告')])
  expect(popup()!.querySelectorAll('[role="meter"]')).toHaveLength(2)
  // The row named no account: the figures say whose they are.
  expect(popup()!.textContent).toContain('user@example.com')
})

it('keeps showing Antigravity figures read in this run on a row that names no account, and never a kept one', async () => {
  // Read now: still shown once past `fresh` (a stale reading waits to be replaced, it is not hidden behind a skeleton).
  control.reading = { kind: 'windows', readAt: Date.now(), account: 'user@example.com', windows: [{ group: 'Gemini models', windowMinutes: 300, usedPercent: 10 }] }
  render(true, 'antigravity', null, true)
  await until('the reading is shown', () => host.querySelectorAll('[role="meter"]').length === 1)
  await act(() => queryClient.invalidateQueries({ refetchType: 'none' }))
  await new Promise(resolve => setTimeout(resolve, 100))
  expect(host.querySelectorAll('[role="meter"]')).toHaveLength(1)
  expect(host.querySelector('[data-testid="model-quota-loading"]')).toBeNull()
})

it('does not show a kept Antigravity reading from before this run on a row that names no account', async () => {
  control.reading = { kind: 'windows', readAt: 1_790_000_000_000, account: 'user@example.com', windows: [{ group: 'Gemini models', windowMinutes: 300, usedPercent: 10 }] }
  render(true, 'antigravity', null, true)
  await until('the reading is committed', () => control.reads.length === 1)
  await new Promise(resolve => setTimeout(resolve, 200))
  expect(host.querySelector('[role="meter"]')).toBeNull()
})

it('says why an Antigravity reading has no figures, instead of keeping the last ones', async () => {
  control.reading = { kind: 'unavailable', reason: 'account-mismatch', readAt: 1_790_000_000_000, replacesPrevious: true }
  // As the Settings row draws it: the row stays, its quota slot says why.
  render(true, 'antigravity', 'Test account', true)
  await until('the reason is shown', () => host.querySelector('[data-testid="model-quota-unavailable"]') !== null)
  expect(host.textContent).toContain('额度属于另一个账号，不显示')
  expect(host.querySelector('[role="meter"]')).toBeNull()
})

it('does not show Antigravity figures that name another account than the row', async () => {
  control.reading = { kind: 'windows', readAt: 1_790_000_000_000, account: 'other@example.com', windows: [{ group: 'Gemini models', windowMinutes: 300, usedPercent: 10 }] }
  render(true, 'antigravity', 'user@example.com', true)
  await until('the reading is committed', () => control.reads.length === 1)
  await new Promise(resolve => setTimeout(resolve, 200))
  expect(host.querySelector('[role="meter"]')).toBeNull()
  // Said, not an endless wait: the skeleton never stays for another account's figures.
  expect(host.querySelector('[data-testid="model-quota-loading"]')).toBeNull()
  expect(host.querySelector('[data-testid="model-quota-unavailable"]')).not.toBeNull()
})
