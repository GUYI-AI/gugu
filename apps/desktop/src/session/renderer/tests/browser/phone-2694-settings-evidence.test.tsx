import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives'
import { PhoneViewportContext } from '@/mobile/usePhoneViewport'
import type { Device } from '@gugu/core/shared/types/chat'
import { i18n } from '@/i18n'
import { FeedbackModal } from '@/components/FeedbackModal'
import { SettingsPanel } from '@/components/SettingsPanel'
import { DevicesContext, type DevicesContextValue } from '@/store/devicesContext'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerSettingsCatalog'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/styles/tokens.css'
import '@renderer/lib/stores/app-state'

vi.mock('@gugu/core/cloud/config', async original => ({
  ...await original<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'fixture',
}))
vi.mock('@/platform', async original => {
  const { platform, ...other } = await original<typeof import('@/platform')>()
  return { ...other, platform: { ...platform, kind: 'capacitor', capabilities: {
    ...platform.capabilities, modelSettings: false, mobileApps: true,
  } } }
})
vi.mock('@/lib/voice/voice-models', async original => {
  const actual = await original<typeof import('@/lib/voice/voice-models')>()
  const { replica } = await import('@/lib/replica')
  return { ...actual, voiceModels: replica({ name: 'phone2694-fixture-voice', scope: 'account',
    read: async () => ({ default: 'fixture-asr', models: [{ id: 'fixture-asr', name: 'Qwen3 ASR', tagline: '' }] }),
  }) }
})
vi.mock('@renderer/lib/stores/use-agents', async original => ({
  ...await original<object>(),
  useManagementAgents: () => ({ state: 'value', stale: false, error: null,
    value: [
      { id: 'codex', name: 'Codex', description: '在项目里编写、运行和检查代码。' },
      { id: 'claude', name: 'Claude Code', description: '在终端里阅读、修改和测试代码。' },
      { id: 'gemini', name: 'Gemini CLI', description: '在当前项目里执行编程任务。' },
      { id: 'pi', name: 'Pi', description: '在手机或电脑上运行的轻量编程智能体。' },
    ],
  }),
}))

const desktop: Device = { device_id: 'fixture-desktop', label: 'Mac Studio', hostname: 'studio.test',
  platform: 'darwin', status: 'online', is_online: true, last_seen_at: new Date().toISOString(),
  capabilities: { host_kind: 'desktop', terminals: [], runtimes: [] } }
const devices: DevicesContextValue = { devices: [desktop], loading: false, error: null,
  refresh: async () => {}, rename: async () => {}, remove: async () => {}, listBoundAgents: async () => [] }
let harness: ReturnType<typeof createReactHarness>
beforeEach(async () => {
  await page.viewport(348, 694)
  await i18n.changeLanguage('zh-CN')
  document.documentElement.dataset.theme = 'light'
  document.documentElement.setAttribute('data-phone-root', '')
  vi.stubGlobal('__APP_VERSION__', '0.3.19')
  harness = createReactHarness()
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex'
})
afterEach(() => {
  harness.cleanup()
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('data-phone-root')
  vi.unstubAllGlobals()
})

async function capture(id: string) {
  if (!import.meta.env.VITE_PHONE_2694_D_CAPTURE) return
  await document.fonts.ready
  expect([window.innerWidth, window.innerHeight]).toEqual([348, 694])
  await page.screenshot({ path: `__screenshots__/phone-2694-D/${id}.png`, animations: 'disabled' })
}
it.each([['F60', 'model', 'settings-model-pane'], ['F62', 'apps', 'phone-market']] as const)(
  'loads the synthetic catalog through the real %s settings entry', async (flow, section, target) => {
    await renderWithAppProviders(harness, <UiPortalContainerProvider value={harness.container}>
      <PhoneViewportContext.Provider value={{ viewportHeight: 754, viewportOffsetTop: 0, inputFocused: false, keyboardVisible: false }}>
        <DevicesContext.Provider value={devices}><SettingsPanel mobile inline /></DevicesContext.Provider>
      </PhoneViewportContext.Provider>
    </UiPortalContainerProvider>)
    await page.getByTestId(`settings-nav-${section}`).click()
    await expect.element(page.getByTestId(target)).toBeVisible()
    if (flow === 'F60') await expect.element(page.getByTestId('settings-voice-input-model')).toHaveTextContent('Qwen3 ASR')
    if (flow === 'F62') {
      const tab = page.getByTestId('phone-market').element().querySelector('.phone-market-tabs [role="tab"][aria-selected="true"]')!
      const { color, backgroundColor } = getComputedStyle(tab)
      expect(backgroundColor).not.toBe(color)
      expect(backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
      for (const name of ['Codex', 'Claude Code', 'Gemini CLI', 'Pi']) await expect.element(page.getByText(name, { exact: true })).toBeVisible()
    }
    await capture(flow)
    if (flow === 'F60') {
      await page.getByTestId('voice-input-info-open').click()
      const info = page.getByTestId('voice-input-info-sheet')
      await expect.element(info).toHaveFocus()
      await expect.element(info.getByRole('heading')).toHaveTextContent('语音输入')
      await expect.element(info).toHaveTextContent('语音转文字用的模型')
      await vi.waitFor(() => {
        const popup = info.element()
        const box = popup.getBoundingClientRect()
        const grip = popup.querySelector('.gg-phone-sheet-drag-handle > span')!
        const gripBox = grip.getBoundingClientRect()
        expect([gripBox.width, gripBox.height]).toEqual([36, 4])
        expect(gripBox.top - (box.top + (popup as HTMLElement).clientTop)).toBeCloseTo(12, 0)
        const pixel = document.createElement('canvas').getContext('2d')!
        pixel.fillStyle = '#fff'
        pixel.fillRect(0, 0, 1, 1)
        pixel.fillStyle = getComputedStyle(grip).backgroundColor
        pixel.fillRect(0, 0, 1, 1)
        expect([...pixel.getImageData(0, 0, 1, 1).data]).toEqual([237, 237, 237, 255])
        expect(harness.container.contains(popup)).toBe(false)
        expect([box.left, box.right]).toEqual([8, 340])
        expect(box.bottom).toBeCloseTo(window.innerHeight - 8, 0)
        expect(popup.querySelector('p')!.getBoundingClientRect().bottom).toBeLessThan(box.bottom)
        const backdrop = popup.parentElement!.parentElement!.querySelector('.gg-sheet-backdrop')!
        const bounds = backdrop.getBoundingClientRect()
        expect([bounds.left, bounds.top, bounds.right, bounds.bottom]).toEqual([0, 0, 348, 694])
        expect(getComputedStyle(backdrop).backgroundColor).toBe('rgba(0, 0, 0, 0.16)')
      })
      await capture('F60-info')
      await page.getByTestId('voice-input-info-close').click()
      await expect.element(info).not.toBeInTheDocument()
    }
  },
)

it.each([['light', false], ['dark', false], ['light', true]] as const)(
  'matches F64 signed feedback geometry in %s (separate logs row: %s) without sending feedback', async (theme, hasLogs) => {
  document.documentElement.dataset.theme = theme
  await renderWithAppProviders(harness, <FeedbackModal context={{}} attachments={{
    screenshot: null, bundle: hasLogs ? new Uint8Array([1, 2, 3]) : null, items: hasLogs ? [{ kind: 'logs', bytes: 212 }] : [],
  }} onClose={vi.fn()} />)
  const modal = page.getByTestId('feedback-modal')
  await expect.element(modal).toBeVisible()
  await expect.element(page.getByTestId('feedback-attachments')).toBeVisible()
  expect(modal.element().querySelector('textarea')?.value).toBe('')
  await vi.waitFor(() => {
    const popup = modal.element()
    expect(popup.getBoundingClientRect().left).toBeCloseTo(8, 0)
    expect(window.innerWidth - popup.getBoundingClientRect().right).toBeCloseTo(8, 0)
    expect(document.activeElement).not.toBe(popup.querySelector('.gg-phone-sheet-drag-handle'))
    const title = popup.querySelector('.gg-phone-bottom-sheet-title-row > h2')!
    const description = popup.querySelector('.gg-feedback-description-label')!
    const shotLabel = popup.querySelector('.gg-feedback-shots-label')!
    const textarea = popup.querySelector('textarea')!
    const close = popup.querySelector('.gg-phone-bottom-sheet-close')!
    const closeIcon = close.querySelector('svg')!
    const detailBlock = popup.querySelector('[data-testid="feedback-attachments"]')!
    const details = detailBlock.querySelector(':scope > div:first-child')!
    const deviceInfo = [...detailBlock.querySelectorAll(':scope > div[data-sent]')].at(-1)!
    const version = detailBlock.querySelector(':scope > div:last-of-type')!
    const omit = detailBlock.querySelector(':scope > label')!
    const toggle = omit.querySelector('[role="switch"]')!
    const track = toggle.querySelector<HTMLElement>('[data-slot="switch-track"]')!
    const thumb = toggle.querySelector('[data-slot="switch-thumb"]')!
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    const frame = track.getBoundingClientRect(), knob = thumb.getBoundingClientRect()
    expect([Math.round(frame.x), frame.width, frame.height]).toEqual([276, 44, 28])
    expect([knob.x - frame.x, knob.y - frame.y, knob.width, knob.height]).toEqual([4, 4, 20, 20])
    expect(getComputedStyle(track).boxShadow).toBe('none')
    const expected = document.createElement('span')
    expected.style.backgroundColor = 'var(--selected)'
    track.append(expected)
    expect(getComputedStyle(track).backgroundColor).toBe(getComputedStyle(expected).backgroundColor)
    expected.remove()
    const add = popup.querySelector('.gg-feedback-add-shot')!
    const cancel = popup.querySelector('.gg-feedback-cancel')!
    expect(description.getBoundingClientRect().top - title.getBoundingClientRect().top).toBeCloseTo(35, 0)
    const titleY = title.getBoundingClientRect().top
    expect([textarea, shotLabel, add, details].map(element => Math.round(element.getBoundingClientRect().top - titleY))).toEqual([56, 196, 240, 308])
    expect(details.getBoundingClientRect().height).toBeCloseTo(32, 0)
    // Its one line sits in the middle of the 32px row, as signed, not at its top.
    const heading = document.createRange()
    heading.selectNodeContents(details)
    const headingText = heading.getBoundingClientRect(), detailsBox = details.getBoundingClientRect()
    expect(Math.abs(headingText.top + headingText.height / 2 - (detailsBox.top + detailsBox.height / 2))).toBeLessThan(1)
    const extraLogRow = hasLogs ? 16 : 0
    expect([deviceInfo, version, omit.querySelector(':scope > span:last-child')!].map(element => Math.round(element.getBoundingClientRect().top - titleY))).toEqual([344, 364, 398].map(y => y + extraLogRow))
    expect(shotLabel.getBoundingClientRect().height).toBeCloseTo(44, 0)
    const glyphBox = closeIcon.getBoundingClientRect()
    expect(glyphBox.top + glyphBox.height / 2).toBeCloseTo(titleY + title.getBoundingClientRect().height / 2, 0)
    expect(close.getBoundingClientRect()).toMatchObject({ width: 44, height: 44 })
    expect(textarea.getBoundingClientRect()).toMatchObject({ width: 292, height: 116 })
    expect(getComputedStyle(textarea).borderTopLeftRadius).toBe('16px')
    expect(getComputedStyle(close).borderTopLeftRadius).toBe('50%')
    expect(getComputedStyle(add).borderTopLeftRadius).toBe('50%')
    expect(add.getBoundingClientRect().left).toBeCloseTo(28, 0)
    expect(cancel.getBoundingClientRect().left).toBeCloseTo(28, 0)
    expect(cancel.getBoundingClientRect().width).toBeCloseTo(48, 0)
    expect(Number.parseFloat(getComputedStyle(popup).borderBottomLeftRadius)).toBeGreaterThan(0)
  })
  if (!hasLogs) await capture(theme === 'light' ? 'F64' : 'F64-dark')
})
