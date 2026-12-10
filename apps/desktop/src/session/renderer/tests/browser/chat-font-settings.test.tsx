import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { PhoneLayer } from '@/mobile/PhoneLayer'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { LocalizationProvider, i18n, setLocalePreference } from '@/i18n'
import { ThemeProvider } from '@/store/theme'
import { readDevicePreferences, writeDevicePreferences } from '@/lib/devicePreferences'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerSettingsCatalog'
import '@/i18n/registerMessagingCatalog'
import '@/session/renderer/features/apps/app-conversation.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/styles/sora.css'
import '@/styles/tokens.css'

vi.mock('@gugu/core/cloud/config', async original => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }))
vi.mock('@/store/devicesRead', () => ({ readDevices: async () => [] }))
const { SettingsPanel } = await import('@/components/SettingsPanel')
await import('@renderer/lib/stores/app-state')

const phase = import.meta.env.VITE_SETTINGS_CAPTURE_PHASE
const labelRects = (el: Element) => {
  const range = document.createRange()
  range.selectNodeContents(el)
  return [...range.getClientRects()].filter(r => r.width > 0 && r.height > 0)
}
const rect = (el: Element) => el.getBoundingClientRect().toJSON() as { left: number; top: number; bottom: number; right: number; width: number; height: number }
const paint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
const controls = (pane: HTMLElement, role: string, label: string) => pane.querySelector<HTMLElement>(`[role="${role}"][aria-label="${label}"]`)

// Capture the real scrollport at overlapping scroll positions. No CSS or elements are hidden to create a comparison.
async function capture(id: string, pane: HTMLElement, body: HTMLElement, appearance: HTMLElement, first: HTMLElement | null, last: HTMLElement | null) {
  const folder = `__screenshots__/chat-font-settings/${phase}/${id}`
  const paneRect = rect(pane), bodyRect = rect(body)
  const pageElement = body.querySelector<HTMLElement>('.gg-settings-page')!
  const relativeY = (el: HTMLElement, side: 'top' | 'bottom') => rect(el)[side] - bodyRect.top
  const layout = {
    id, phase, dpr: devicePixelRatio, pane: paneRect, body: bodyRect,
    scrollHeight: body.scrollHeight, clientHeight: body.clientHeight,
    pageBottom: relativeY(pageElement, 'bottom'),
    appearanceBottom: relativeY(appearance, 'bottom'),
    firstAddedTop: first && relativeY(first, 'top'), lastAddedBottom: last && relativeY(last, 'bottom'),
    rows: [...body.querySelectorAll<HTMLElement>('.gg-settings-row')].map(row => ({
      title: row.querySelector('.gg-settings-row-title')?.textContent,
      top: relativeY(row, 'top'), bottom: relativeY(row, 'bottom'),
    })),
    scrolls: [] as number[],
  }
  const limit = Math.max(0, body.scrollHeight - body.clientHeight)
  for (let requested = 0, index = 0; ; requested += Math.max(1, body.clientHeight - 32), index++) {
    body.scrollTop = Math.min(limit, requested)
    await paint()
    layout.scrolls.push(body.scrollTop)
    await page.screenshot({ element: pane, path: `${folder}/${index}.png` })
    if (body.scrollTop >= limit - 1) break
  }
  body.scrollTop = 0
  console.log('SETTINGS_PIXELS ' + JSON.stringify(layout))
}

it.each([1280, 390, 320])('draws the real General detail pane at %ipx; Appearance labels remain one line', async width => {
  const mobile = width < 720
  await page.viewport(width, width === 320 ? 720 : mobile ? 844 : 900)
  document.documentElement.toggleAttribute('data-phone-root', mobile)
  writeDevicePreferences({ theme: 'light', chatFontSize: 'standard', messageDensity: 'standard' })
  setLocalePreference('zh-CN')
  await i18n.changeLanguage('zh-CN')
  const harness = createReactHarness()
  try {
    await renderWithAppProviders(harness, <LocalizationProvider><ThemeProvider>{mobile ? (
      <PhoneViewportShell mobile data-phone-shell="" data-ta-scope="" className="fixed inset-0 flex flex-col overflow-hidden bg-[var(--ta-panel-bg)]">
        <PhoneLayer open><SettingsPanel mobile inline initialSection="general" onClose={vi.fn()} /></PhoneLayer>
      </PhoneViewportShell>
    ) : <SettingsPanel initialSection="general" onClose={vi.fn()} />}</ThemeProvider></LocalizationProvider>, { auth: null, contacts: {} })
    if (mobile) await page.getByTestId('settings-nav-general').click()
    const pane = document.querySelector<HTMLElement>('[data-settings-section="general"] .gg-settings-detail')!
    expect(pane).not.toBeNull()
    expect(pane.hasAttribute('data-mobile')).toBe(mobile)
    expect(pane.closest('[data-phone-shell]') !== null).toBe(mobile)
    const body = pane.querySelector<HTMLElement>('.gg-settings-body')!
    await until('the real settings detail has settled', () => (pane.closest('[role="dialog"]') ?? pane).getAnimations({ subtree: true }).every(a => a.playState === 'finished'))
    await document.fonts.ready
    await userEvent.hover(pane.querySelector<HTMLElement>('.gg-pane-title')!)
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    await paint()
    const role = mobile ? 'tablist' : 'radiogroup'
    const appearance = controls(pane, role, '外观')!
    const appearanceRow = appearance.closest<HTMLElement>('.gg-settings-row')!
    const fonts = controls(pane, role, '字体大小')
    const densities = controls(pane, role, '消息密度')
    const options = [...appearance.querySelectorAll<HTMLButtonElement>('button')]
    expect(options.map(button => button.textContent)).toEqual(['浅色', '深色', '跟随系统'])
    const geometry = options.map(button => {
      const text = labelRects(button), box = rect(button)
      return { label: button.textContent, lines: new Set(text.map(r => r.top)).size,
        width: box.width, height: box.height,
        inBounds: text.every(r => r.left >= box.left - 0.5 && r.right <= box.right + 0.5) && box.left >= rect(body).left && box.right <= rect(body).right,
      }
    })
    if (phase) {
      console.log('APPEARANCE_LINES ' + JSON.stringify({ width, phase, geometry, row: rect(appearanceRow), control: rect(appearance), bodyPad: getComputedStyle(body).paddingInline }))
      await capture(mobile ? `phone-${width}` : 'desktop', pane, body, appearanceRow, fonts?.closest<HTMLElement>('.gg-settings-row') ?? null, densities?.closest<HTMLElement>('.gg-settings-row') ?? null)
    }
    // The proof captures old dev and the original feature before enforcing the new acceptance gate.
    if (phase === 'baseline' || phase === 'feature-start') return
    expect(geometry.map(g => [g.lines, g.inBounds])).toEqual([[1, true], [1, true], [1, true]])
    expect(fonts).not.toBeNull()
    expect(densities).not.toBeNull()
    const fontOptions = [...fonts!.querySelectorAll<HTMLButtonElement>('button')]
    expect(fontOptions.map(button => button.textContent)).toEqual(['小', '标准', '大', '更大', '特大'])
    const selected = mobile ? 'aria-selected' : 'aria-checked'
    expect(fontOptions[1].getAttribute(selected)).toBe('true')
    await userEvent.click(fontOptions[4])
    expect(readDevicePreferences().chatFontSize).toBe('largest')
    expect(getComputedStyle(fonts!.closest('.gg-settings-row')!.querySelector('.gg-settings-row-title')!).fontSize).toBe(mobile ? '16px' : '14px')
    expect(fontOptions[4].getAttribute(selected)).toBe('true')
    const compact = densities!.querySelector<HTMLButtonElement>('button')!
    compact.focus()
    await userEvent.keyboard('{Enter}')
    expect(readDevicePreferences().messageDensity).toBe('compact')
    expect(compact.getAttribute(selected)).toBe('true')
    if (mobile) {
      const row = fonts!.closest('.gg-settings-row')!
      expect(rect(fonts!).top).toBeGreaterThanOrEqual(rect(row.querySelector('.gg-settings-row-title')!).bottom)
      expect(rect(fonts!).right).toBeLessThanOrEqual(width)
    }
  } finally {
    harness.cleanup()
    document.documentElement.removeAttribute('data-phone-root')
    await act(async () => writeDevicePreferences({ chatFontSize: 'standard', messageDensity: 'standard' }))
  }
}, 20000)
