import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { AboutSection } from '@/components/settings/AboutSection'
import { HeatLegend, UsageHeatmap } from '@/components/usage/UsageHeatmap'
import { getLocaleSnapshot, i18n, setLocalePreference } from '@/i18n'
import { readThemePreference, writeThemePreference } from '@renderer/lib/theme/host-theme'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerSettingsCatalog'
import '@/styles/tokens.css'
import '@/components/settings/settings.css'
import '@/components/usage/usage.css'
import '@renderer/index.css'

const version = '0.3.23-beta.5288.1+20261212.001'
vi.mock('@/platform', async original => {
  const { platform, ...rest } = await original<typeof import('@/platform')>()
  return { ...rest, platform: { ...platform, capabilities: { ...platform.capabilities, appVersion: true }, getAppVersion: async () => '0.3.23-beta.5288.1+20261212.001' } }
})

const previousLocale = getLocaleSnapshot().preference
const previousTheme = readThemePreference()
const previousScale = document.documentElement.style.getPropertyValue('--text-scale')
let harness: ReturnType<typeof createReactHarness>
afterEach(() => {
  harness?.cleanup()
  setLocalePreference(previousLocale)
  writeThemePreference(previousTheme)
  document.documentElement.style.setProperty('--text-scale', previousScale)
})

function versionRects(element: Element) {
  const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  for (let node = text.nextNode(); node; node = text.nextNode()) {
    const start = node.textContent?.indexOf(version) ?? -1
    if (start < 0) continue
    const range = document.createRange()
    range.setStart(node, start)
    range.setEnd(node, start + version.length)
    return [...range.getClientRects()]
  }
  return []
}

it.each([
  ['light', 'en-US', 1.25], ['dark', 'en-US', 1.25],
  ['light', 'zh-CN', 1], ['dark', 'zh-CN', 1],
] as const)('%s %s keeps the final month and unbroken version inside the phone page', async (theme, locale, scale) => {
  await page.viewport(375, 720)
  setLocalePreference(locale)
  await i18n.changeLanguage(locale)
  writeThemePreference(theme)
  document.documentElement.style.setProperty('--text-scale', String(scale))
  harness = createReactHarness()
  await harness.render(<main style={{ padding: '16px', background: 'var(--bg)', minHeight: '100vh' }}>
    <section className="gg-usage" aria-label={i18n.t('usage.heat.less', { ns: 'settings' })}>
      <UsageHeatmap today="2026-12-07" data={[{ date: '2026-12-01', count: 2 }]} formatValue={String} />
      <HeatLegend />
    </section>
    <AboutSection />
  </main>)
  await until('the About version is ready', () => harness.container.querySelector('.gg-about-version')?.textContent?.includes(version) === true)
  const month = harness.container.querySelector('.gg-usage-months span:last-child')!
  const grid = harness.container.querySelector('[data-testid="usage-heatmap-grid"]')!
  const row = harness.container.querySelector('.gg-about-version')!
  const notes = row.querySelector('[data-testid="about-release-notes"]')!
  const text = row.querySelector('.gg-about-text')!
  const phase = import.meta.env.VITE_Q_CAPTURE
  if (phase) await page.screenshot({ path: `__screenshots__/Q707-${locale}-${theme}-${phase}.png`, animations: 'disabled' })
  expect.soft(month.textContent).toBe(new Intl.DateTimeFormat(locale, { month: 'short' }).format(new Date(2026, 11, 1)))
  expect.soft(month.getBoundingClientRect().right - grid.getBoundingClientRect().right, 'December ends at the grid edge').toBeCloseTo(0, 0)
  const rects = versionRects(text)
  expect.soft(rects, 'the version number remains one unbroken line').toHaveLength(1)
  for (const rect of [...rects, notes.getBoundingClientRect()]) {
    expect.soft(rect.left).toBeGreaterThanOrEqual(row.getBoundingClientRect().left - 1)
    expect.soft(rect.right).toBeLessThanOrEqual(row.getBoundingClientRect().right + 1)
  }
})

