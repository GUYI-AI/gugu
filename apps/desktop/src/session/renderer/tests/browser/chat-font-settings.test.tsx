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
async function capture(id: string, pane: HTMLElement, body: HTMLElement) {
  const folder = `__screenshots__/chat-font-settings/${phase}/${id}`
  const limit = Math.max(0, body.scrollHeight - body.clientHeight)
  for (let requested = 0, index = 0; ; requested += Math.max(1, body.clientHeight - 32), index++) {
    body.scrollTop = Math.min(limit, requested)
    await paint()
    await page.screenshot({ element: pane, path: `${folder}/${index}.png` })
    if (body.scrollTop >= limit - 1) break
  }
  body.scrollTop = 0
}

it.each([
  { width: 1280, locale: 'zh-CN', scale: 1 },
  { width: 390, locale: 'zh-CN', scale: 1 },
  { width: 320, locale: 'zh-CN', scale: 1 },
  { width: 375, locale: 'zh-CN', scale: 1 },
  { width: 375, locale: 'en-US', scale: 1.25 },
] as const)('keeps appearance, font-size and density options usable at $width px in $locale at $scale×', async ({ width, locale, scale }) => {
  const mobile = width < 720
  await page.viewport(width, width === 320 ? 720 : mobile ? 844 : 900)
  document.documentElement.toggleAttribute('data-phone-root', mobile)
  writeDevicePreferences({ theme: 'light', chatFontSize: 'standard', messageDensity: 'standard' })
  document.documentElement.style.setProperty('--text-scale', String(scale))
  setLocalePreference(locale)
  await i18n.changeLanguage(locale)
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
    const label = (key: string) => i18n.t(`settings.general.${key}`, { ns: 'main' })
    const appearance = controls(pane, role, label('theme'))!
    const fonts = controls(pane, role, label('chatFontSize'))
    const densities = controls(pane, role, label('messageDensity'))
    const options = [...appearance.querySelectorAll<HTMLButtonElement>('button')]
    expect(options.map(button => button.textContent)).toEqual(['light', 'dark', 'system'].map(label))
    const geometry = options.map(button => {
      const text = labelRects(button), box = rect(button)
      return { label: button.textContent, lines: new Set(text.map(r => r.top)).size,
        width: box.width, height: box.height,
        inBounds: text.every(r => r.left >= box.left - 0.5 && r.right <= box.right + 0.5) && box.left >= rect(body).left && box.right <= rect(body).right,
      }
    })
    const captureId = width === 375 ? `phone-${width}-${locale}-${scale}` : mobile ? `phone-${width}` : 'desktop'
    if (phase) await capture(captureId, pane, body)
    // The proof captures old dev and the original feature before enforcing the new acceptance gate.
    if (phase === 'baseline' || phase === 'feature-start') return
    expect(geometry.map(g => g.lines)).toEqual([1, 1, 1])
    expect(geometry.every(g => g.inBounds)).toBe(true)
    expect(fonts).not.toBeNull()
    expect(densities).not.toBeNull()
    const fontOptions = [...fonts!.querySelectorAll<HTMLButtonElement>('button')]
    const sizes = ['small', 'standard', 'large', 'larger', 'largest'] as const
    const densityOptions = [...densities!.querySelectorAll<HTMLButtonElement>('button')]
    expect(fontOptions.map(button => button.textContent)).toEqual(sizes.map(size => label(`chatFontSizeOptions.${size}`)))
    expect(densityOptions.map(button => button.textContent)).toEqual(['compact', 'standard', 'loose'].map(density => label(`messageDensityOptions.${density}`)))
    if (mobile) {
      const bounds = rect(fonts!.closest('.gg-settings-card')!)
      for (const option of [...fontOptions, ...densityOptions]) {
        const box = rect(option)
        const text = labelRects(option)
        expect(box.left).toBeGreaterThanOrEqual(bounds.left)
        expect(box.right).toBeLessThanOrEqual(bounds.right)
        expect(box.height).toBeGreaterThanOrEqual(44)
        expect(text).toHaveLength(1)
        expect(text[0].left).toBeGreaterThanOrEqual(box.left)
        expect(text[0].right).toBeLessThanOrEqual(box.right)
      }
    }
    const selected = mobile ? 'aria-selected' : 'aria-checked'
    expect(fontOptions[1].getAttribute(selected)).toBe('true')
    for (const [index, size] of sizes.entries()) {
      await userEvent.click(fontOptions[index])
      expect(readDevicePreferences().chatFontSize).toBe(size)
      expect(fontOptions[index].getAttribute(selected)).toBe('true')
    }
    expect(getComputedStyle(fonts!.closest('.gg-settings-row')!.querySelector('.gg-settings-row-title')!).fontSize).toBe(mobile ? `${16 * scale}px` : '14px')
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
    document.documentElement.style.removeProperty('--text-scale')
    await act(async () => writeDevicePreferences({ chatFontSize: 'standard', messageDensity: 'standard' }))
  }
}, 20000)
