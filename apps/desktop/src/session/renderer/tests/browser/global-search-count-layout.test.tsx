import { createRoot, type Root } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { i18n } from '@/i18n'
import { followRendererSession } from '@/lib/replica'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { GlobalSearch } from '@renderer/features/global-search/global-search'
import { EVERYWHERE, forgetSearches, rememberSearch, resetSearchSession } from '@renderer/features/global-search/search-session'
import type { SearchView } from '@renderer/features/global-search/use-global-search'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { PhoneMessageSearch } from '@/mobile/chat/PhoneMessageSearch'
import { until, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@/styles/tokens.css'
import '@renderer/index.css'

const { search, native, commands } = vi.hoisted(() => ({ search: vi.fn<() => SearchView>(), native: { enabled: false },
  commands: { current: [] as { id: string; execute: () => void }[] } }))
vi.mock('@/platform', async (original) => {
  const actual = await original<typeof import('@/platform')>()
  return { ...actual, platform: new Proxy(actual.platform, { get: (target, key, receiver) =>
    key === 'kind' && native.enabled ? 'capacitor' : Reflect.get(target, key, receiver) }) }
})
vi.mock('@renderer/lib/commands/use-command-provider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/lib/commands/use-command-provider')>()),
  useCommandProvider: ({ getCommands }: { getCommands: () => typeof commands.current }) => { commands.current = getCommands() },
}))
vi.mock('@/lib/shellTab', async (original) => ({ ...await original<object>(), useShellTabStore: () => ({ searchLeft: () => undefined }) }))
vi.mock('@/store/theme', async (original) => ({ ...await original<object>(), useTheme: () => ({ theme: 'light' }) }))
vi.mock('@renderer/features/global-search/use-global-search', async (original) => ({
  ...await original<typeof import('@renderer/features/global-search/use-global-search')>(),
  useGlobalSearch: search,
}))

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  native.enabled = false
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  resetSearchSession({ text: 'Wee' })
})
afterEach(() => {
  root.unmount()
  container.remove()
  resetSearchSession()
  vi.restoreAllMocks()
})

// Control only the read's answer; measure the real panel, translations, Unknown and CSS in Chromium.
function draw(sessions: boolean, counts: SearchView['counts'], capped = false) {
  search.mockReturnValue({ query: 'Wee', scopes: [], unresolved: null, hits: counts === null ? null : [],
    counts, capped, elsewhere: null, loading: counts === null, awaitsCloud: false, error: null, stale: false })
  flushSync(() => root.render(<SessionLocalizationProvider><GlobalSearch sessions={sessions} onClose={() => {}} onOpen={() => {}} /></SessionLocalizationProvider>))
  return [...container.querySelectorAll<HTMLElement>('[role=tab]')]
}

function PhoneSearchFixture() {
  return <SessionLocalizationProvider><PhoneViewportShell mobile data-phone-shell="" data-ta-scope=""><PhoneMessageSearch /></PhoneViewportShell></SessionLocalizationProvider>
}

for (const [width, height] of [[390, 844], [1180, 820]] as const) {
  it(`native ${width}px: keeps search and Cancel above the keyboard and exits by touch`, async () => {
    native.enabled = true
    document.documentElement.dataset.theme = 'light'
    await page.viewport(width, height)
    await i18n.changeLanguage('en-US')
    resetSearchSession()
    search.mockReturnValue({ query: '', scopes: [], unresolved: null, hits: [], counts: null,
      capped: false, elsewhere: null, loading: false, awaitsCloud: false, error: null, stale: false })
    const viewport = window.visualViewport!
    const visibleHeight = vi.spyOn(viewport, 'height', 'get').mockReturnValue(height)
    vi.spyOn(viewport, 'offsetTop', 'get').mockReturnValue(0)
    flushSync(() => root.render(<PhoneSearchFixture />))
    flushSync(() => commands.current.find(command => command.id === 'app.searchPanel')!.execute())
    await until('the full-screen phone search is shown', () => document.querySelector('[data-testid=global-search]') !== null)

    visibleHeight.mockReturnValue(360)
    window.dispatchEvent(new Event('resize'))
    await until('the search follows the keyboard viewport', () =>
      document.querySelector('[data-testid=phone-message-search]')?.getBoundingClientRect().height === 360)
    await waitForEntranceSettled(document.querySelector('[data-testid=phone-message-search]')!)
    const input = document.querySelector<HTMLInputElement>('[data-testid=global-search-input]')!
    const cancel = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Cancel')!
    for (const control of [input, cancel]) {
      const rect = control.getBoundingClientRect()
      expect(rect.top).toBeGreaterThanOrEqual(0)
      expect(rect.bottom).toBeLessThanOrEqual(360)
      expect(control.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))).toBe(true)
    }
    // The panel carries no keyboard hints of its own, so nothing sits under the keyboard.
    expect(document.querySelector('[data-search-keyboard-hints]')).toBeNull()
    await page.screenshot({ path: `__screenshots__/ipad-search-2069/after-${width}-keyboard.png` })
    // Closing a full-screen page must not reveal a dimming layer between two undimmed pages.
    const backdrop = document.querySelector<HTMLElement>('.gg-sheet-backdrop')!
    const closingFill = new Promise<string>((resolve) => {
      const observer = new MutationObserver(() => {
        if (!backdrop.hasAttribute('data-ending-style')) return
        observer.disconnect()
        resolve(getComputedStyle(backdrop).backgroundColor)
      })
      observer.observe(backdrop, { attributes: true, attributeFilter: ['data-ending-style'] })
    })
    await userEvent.click(cancel)
    expect(await closingFill).toBe('rgba(0, 0, 0, 0)')
    await until('touching Cancel leaves the search', () => !document.querySelector('[data-testid=global-search]'))
  })
}
const bounds = (tabs: HTMLElement[]) => tabs.map((tab) => {
  const { x, y, width, height } = tab.getBoundingClientRect()
  return { x, y, width, height }
})

for (const language of ['en-US', 'zh-CN']) {
  for (const sessions of [true, false]) {
    it(`${language}/${sessions ? 'desktop' : 'phone'}: keeps filter positions and widths through unknown, zero and capped counts`, async () => {
      await page.viewport(sessions ? 900 : 360, 800)
      container.style.width = sessions ? '672px' : '360px'
      await i18n.changeLanguage(language)
      const unknown = draw(sessions, null)
      await document.fonts.ready
      expect(unknown).toHaveLength(sessions ? 4 : 3)
      expect(unknown.every((tab) => tab.querySelector('[data-unknown]'))).toBe(true)
      const initial = bounds(unknown)
      expect(initial.every((rect) => rect.width > 24 && rect.height > 0)).toBe(true)

      for (const value of [0, null, 1, 12, 99, 100, 0]) {
        const counts = value === null ? null : { all: value, message: value, task: value, file: value }
        const tabs = draw(sessions, counts, value === 100)
        expect(bounds(tabs), `counts=${value}`).toEqual(initial)
        for (const tab of tabs) {
          const slot = tab.lastElementChild as HTMLElement
          expect(slot.scrollWidth).toBeLessThanOrEqual(slot.clientWidth)
          if (value === null) expect(slot.querySelector('[data-unknown]')).not.toBeNull()
          else expect(slot.textContent).toBe(value === 100 ? '100+' : String(value))
        }
      }
      const row = container.querySelector<HTMLElement>('[role=tablist]')!
      expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1)
    })
  }
}


it('shows phone recent searches as vertical touch rows and clears history', async () => {
  native.enabled = true
  await page.viewport(348, 694)
  await i18n.changeLanguage('zh-CN')
  document.documentElement.dataset.theme = 'light'
  resetSearchSession()
  followRendererSession('SIGNED_IN', 'fixture-phone-search')
  forgetSearches(EVERYWHERE)
  search.mockReturnValue({ query: '', scopes: [], unresolved: null, hits: [], counts: null,
    capped: false, elsewhere: null, loading: false, awaitsCloud: false, error: null, stale: false })
  try {
    flushSync(() => root.render(<PhoneSearchFixture />))
    flushSync(() => commands.current.find(command => command.id === 'app.searchPanel')!.execute())
    const capture = async (flow: string) => {
      const sheet = document.querySelector('[data-testid=phone-message-search]')!
      ;(document.activeElement as HTMLElement | null)?.blur()
      await waitForEntranceSettled(sheet)
      await document.fonts.ready
      if (import.meta.env.VITE_PHONE_2694_A_CAPTURE) await page.screenshot({
        path: `__screenshots__/phone-2694-a/${flow}-${innerWidth}x${innerHeight}.png`, animations: 'disabled',
      })
    }
    await until('quick search entry is visible', () => document.querySelectorAll('[data-quick]').length >= 5)
    expect(innerWidth).toBe(348)
    expect(innerHeight).toBe(694)
    await capture('F09')
    for (const words of ['键盘', '签名', '回归记录']) rememberSearch(EVERYWHERE, words)
    flushSync(() => resetSearchSession({ text: '' }))
    const recent = page.getByTestId('global-search-recent')
    await expect.element(recent).toBeVisible()
    const rows = [...document.querySelectorAll<HTMLButtonElement>('[data-testid=global-search-recent] > button')]
    expect(rows).toHaveLength(3)
    for (const [index, row] of rows.entries()) {
      const bounds = row.getBoundingClientRect()
      expect(bounds.height).toBeGreaterThanOrEqual(44)
      expect(bounds.width).toBe(rows[0]!.getBoundingClientRect().width)
      expect(getComputedStyle(row.querySelector('svg')!).display).not.toBe('none')
      if (index > 0) expect(bounds.top).toBeGreaterThanOrEqual(rows[index - 1]!.getBoundingClientRect().bottom)
    }
    await capture('F10')
    await page.getByTestId('global-search-recent-clear').click()
    await expect.element(recent).not.toBeInTheDocument()
  } finally {
    forgetSearches(EVERYWHERE)
    followRendererSession('SIGNED_OUT', null)
  }
})
