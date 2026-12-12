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
] as const)('%s %s keeps month names on their own week and the version unbroken', async (theme, locale, scale) => {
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
  const months = [...harness.container.querySelectorAll('.gg-usage-months span')]
  const grid = harness.container.querySelector('[data-testid="usage-heatmap-grid"]')!
  const row = harness.container.querySelector('.gg-about-version')!
  const notes = row.querySelector('[data-testid="about-release-notes"]')!
  const text = row.querySelector('.gg-about-text')!
  if (import.meta.env.VITE_Q_CAPTURE && locale === 'en-US' && theme === 'light') {
    await page.screenshot({ path: '__screenshots__/Q709-en-US-light-after.png', animations: 'disabled' })
  }
  const label = (month: number) => new Intl.DateTimeFormat(locale, { month: 'short' }).format(new Date(2026, month, 1))
  // The opening December is 2025. The December in the final, 54th week is the one that must be omitted.
  expect.soft(months.map(month => month.textContent)).toEqual([11, 1, 3, 5, 7, 9].map(label))
  const chart = grid.getBoundingClientRect()
  const columns = [1, 10, 19, 27, 36, 45]
  const cells = [...grid.querySelectorAll<HTMLElement>('.gg-usage-cell')]
  for (const [index, month] of months.entries()) {
    const box = month.getBoundingClientRect()
    const cell = cells.find(element => element.style.gridColumnStart === String(columns[index]))
    if (cell) expect.soft(box.left, month.textContent ?? '').toBeCloseTo(cell.getBoundingClientRect().left, 0)
    expect.soft(box.right).toBeLessThanOrEqual(chart.right + 0.5)
  }
  const rects = versionRects(text)
  expect.soft(rects, 'the version number remains one unbroken line').toHaveLength(1)
  for (const rect of [...rects, notes.getBoundingClientRect()]) {
    expect.soft(rect.left).toBeGreaterThanOrEqual(row.getBoundingClientRect().left - 1)
    expect.soft(rect.right).toBeLessThanOrEqual(row.getBoundingClientRect().right + 1)
  }
})


it('still skips the opening fragment of a month with fewer than three weeks', async () => {
  await page.viewport(375, 720)
  setLocalePreference('en-US')
  await i18n.changeLanguage('en-US')
  harness = createReactHarness()
  await harness.render(<section className="gg-usage"><UsageHeatmap today="2026-12-05" data={[]} formatValue={String} /></section>)
  const months = [...harness.container.querySelectorAll('.gg-usage-months span')]
  const grid = harness.container.querySelector('[data-testid="usage-heatmap-grid"]')!
  // This range starts on 30 November 2025. Its first complete month starts one grid column later.
  expect(months[0]?.textContent).toBe('Dec')
  expect(months[0]!.getBoundingClientRect().left).toBeGreaterThan(grid.getBoundingClientRect().left)
})
