import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { i18n } from '@/i18n'
import '@/i18n/registerMainCatalog'
import { AuthContext } from '@/store/auth'
import '@/styles/tokens.css'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'

const hostState = vi.hoisted(() => ({ kind: 'capacitor' as 'capacitor' | 'electron' }))
vi.mock('@/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/platform')>()
  return { ...actual, platform: { ...actual.platform, get kind() { return hostState.kind } } }
})
// The app, for the keyboard test only: the native shell reports the keyboard and never resizes the WebView
// (@@@keyboard-told-to-page). Native from import time would send the session read to a storage plugin web lacks.
const native = vi.hoisted(() => ({ on: false }))
vi.mock('@capacitor/core', async (original) => {
  const actual = await original<typeof import('@capacitor/core')>()
  return { ...actual, Capacitor: { ...actual.Capacitor, isNativePlatform: () => native.on, getPlatform: () => native.on ? 'ios' : 'web' } }
})
vi.mock('@/lib/auth', () => ({ authService: { requestLoginOtp: vi.fn(), verifyLoginOtp: vi.fn() } }))
vi.mock('@/lib/sessionCoordinator', () => ({ sessionCoordinator: {} }))
const googleIdle = { phase: 'idle', busy: false }
vi.mock('@/lib/googleLogin', () => ({ googleLogin: { available: false, subscribe: () => () => {}, getSnapshot: () => googleIdle } }))
const { LoginPage } = await import('@/pages/LoginPage')
let root: Root, host: HTMLDivElement
beforeEach(async () => {
  // The team sign-in entry exists only where the installation offers team organization.
  resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(['team_org']) })
  await i18n.changeLanguage('en-US')
  expect(i18n.t('auth.continue', { ns: 'main' })).not.toBe('auth.continue')
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { native.on = false; root.unmount(); host.remove(); document.documentElement.removeAttribute('data-theme') })

for (const [width, height] of [[1180, 820], [820, 1180], [390, 844]]) {
  for (const theme of ['light', 'dark']) {
    it(`the native phone host keeps one login column at ${width}x${height}, ${theme}`, async () => {
      hostState.kind = 'capacitor'
      document.documentElement.setAttribute('data-theme', theme)
      await page.viewport(width, height)
      root.render(<LoginPage />)
      await until('the real login form is ready', () => !!host.querySelector('input[type="email"]'))
      const shell = host.querySelector<HTMLElement>('.gugu-auth-shell')!
      const brand = host.querySelector<HTMLElement>('.gugu-auth-brand')!
      const form = host.querySelector<HTMLElement>('.gugu-auth-login')!
      expect(getComputedStyle(brand).display).toBe('none')
      expect(brand.getBoundingClientRect().height).toBe(0)
      expect(getComputedStyle(shell).gridTemplateColumns.trim().split(/\s+/)).toHaveLength(1)
      expect(shell.getBoundingClientRect().width).toBeGreaterThan(300)
      expect(shell.getBoundingClientRect().width).toBeLessThanOrEqual(420)
      const bounds = form.getBoundingClientRect()
      expect(bounds.width).toBeGreaterThan(200)
      expect(Math.abs(bounds.x + bounds.width / 2 - width / 2)).toBeLessThan(1)
      expect(host.querySelector('input')!.getBoundingClientRect().height).toBe(44)
      expect(host.querySelector('button[type="submit"]')!.getBoundingClientRect().height).toBe(44)
      expect(getComputedStyle(host.querySelector('.gugu-auth-window-drag')!).display).toBe('none')
      await page.screenshot({ path: `__screenshots__/phone-login-${width}-${theme}.png` })
    })
  }
}

it('retains the desktop login layout at the same wide size', async () => {
  hostState.kind = 'electron'
  await page.viewport(1180, 820)
  root.render(<LoginPage />)
  await until('the desktop login form is ready', () => !!host.querySelector('input[type="email"]'))
  expect(host.querySelector('.gugu-auth-brand')!.getBoundingClientRect().width).toBeGreaterThan(500)
  expect(host.querySelector<HTMLImageElement>('img.gugu-auth-logo')!.getAttribute('src')).toContain('gugu-icon-512.png')
  expect(host.querySelector('img.gugu-auth-phone-illustration')).toBeNull()
  expect(host.querySelector('input')!.getBoundingClientRect().height).toBe(40)
})


it('shows an expired personal login at the F69 viewport and keeps the team login switch', async () => {
  hostState.kind = 'capacitor'
  document.documentElement.setAttribute('data-theme', 'light')
  await page.viewport(348, 694)
  await i18n.changeLanguage('zh-CN')
  root.render(<AuthContext.Provider value={{ user: null, loading: false, status: 'expired', updateUser: vi.fn(), logout: vi.fn() }}>
    <LoginPage />
  </AuthContext.Provider>)
  const rootPage = page.getByTestId('login-page')
  await expect.element(rootPage).toBeVisible()
  await expect.element(page.getByRole('alert')).toHaveTextContent(i18n.t('auth.sessionExpired', { ns: 'main' }))
  expect(rootPage.element().querySelector<HTMLInputElement>('input[type="email"]')!.value).toBe('')
  expect(rootPage.element().querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true)
  expect([window.innerWidth, window.innerHeight]).toEqual([348, 694])
  const form = host.querySelector<HTMLElement>('.gugu-auth-login')!
  const illustration = form.querySelector('img.gugu-auth-phone-illustration')!
  const title = form.querySelector('h1')!
  const subtitle = form.querySelector('.gugu-auth-heading p')!
  const label = form.querySelector('label')!
  const submit = form.querySelector('button[type="submit"]')!
  const accountLink = form.querySelector('.gugu-auth-account-link')!
  const typography = (el: Element) => {
    const { fontSize, lineHeight } = getComputedStyle(el)
    return [fontSize, lineHeight]
  }
  expect([illustration.getBoundingClientRect().width, illustration.getBoundingClientRect().height]).toEqual([48, 48])
  expect(getComputedStyle(illustration).objectFit).toBe('contain')
  for (const link of form.querySelectorAll('.gugu-auth-legal a')) {
    expect(getComputedStyle(link).textUnderlineOffset).toBe('4px')
  }
  expect(form.getBoundingClientRect().left).toBe(24)
  expect(form.getBoundingClientRect().top).toBe(32)
  expect(typography(title)).toEqual(['15px', '20px'])
  expect(getComputedStyle(title).letterSpacing).toBe('-0.375px')
  expect(typography(subtitle)).toEqual(['12px', '16px'])
  expect(typography(label)).toEqual(['15px', '20px'])
  expect(getComputedStyle(label).fontWeight).toBe('500')
  expect(getComputedStyle(form.querySelector('input[type="email"]')!).fontSize).toBe('16px')
  expect(getComputedStyle(submit).opacity).toBe('0.42')
  expect(getComputedStyle(form.querySelector('.gugu-auth-legal')!).lineHeight).toBe('16px')
  expect(typography(submit)).toEqual(['12px', '16px'])
  const ink = getComputedStyle(title).color
  for (const link of form.querySelectorAll('.gugu-auth-legal a')) {
    const { color, fontWeight, textDecorationLine } = getComputedStyle(link)
    expect([color, fontWeight, textDecorationLine]).toEqual([ink, '500', 'underline'])
  }
  const linkRect = accountLink.getBoundingClientRect()
  const range = document.createRange()
  range.selectNodeContents(accountLink)
  const textRect = range.getBoundingClientRect()
  expect(linkRect.top).toBeGreaterThan(600)
  expect(window.innerWidth - textRect.right).toBeCloseTo(16, 0)
  expect(getComputedStyle(accountLink).lineHeight).toBe('16px')
  expect(getComputedStyle(accountLink).color).toBe(ink)
  expect(getComputedStyle(accountLink).fontWeight).toBe('500')
  if (import.meta.env.VITE_PHONE_2694_D_CAPTURE) {
    await document.fonts.ready
    await page.screenshot({ path: '__screenshots__/phone-2694-D/F69.png', animations: 'disabled' })
  }
  await page.getByRole('button', { name: i18n.t('loginEntry', { ns: 'team' }) }).click()
  await expect.element(page.getByRole('alert')).not.toBeInTheDocument()
  const team = host.querySelector<HTMLElement>('[data-phone-team-sign-in]')!
  expect(team).not.toBeNull()
  const teamIllustration = team.querySelector('img.gugu-auth-phone-illustration')!
  expect(teamIllustration.getAttribute('src')).toBe(illustration.getAttribute('src'))
  const teamTitle = team.querySelector('h1')!
  const teamHint = team.querySelector('.gugu-auth-heading p')!
  const teamEmail = team.querySelector('label')!
  const teamSubmit = team.querySelector<HTMLButtonElement>('button[type="submit"]')!
  const create = team.querySelector('.gg-team-auth-mode > button')!
  const personal = page.getByRole('button', { name: i18n.t('personalLogin', { ns: 'team' }) })
  const teamBox = team.getBoundingClientRect()
  expect(teamIllustration.getBoundingClientRect().left).toBe(teamBox.left)
  expect(teamTitle.getBoundingClientRect().top - teamBox.top).toBeCloseTo(60, 0)
  expect(teamHint.getBoundingClientRect().top - teamBox.top).toBeCloseTo(96, 0)
  expect(teamEmail.getBoundingClientRect().top - teamBox.top).toBeCloseTo(128, 0)
  expect(teamSubmit.getBoundingClientRect().top - teamBox.top).toBeCloseTo(216, 0)
  expect(teamSubmit.getBoundingClientRect().height).toBe(44)
  expect(teamSubmit.disabled).toBe(true)
  expect(typography(teamSubmit)).toEqual(['12px', '16px'])
  expect(getComputedStyle(teamSubmit).justifyContent).toBe('flex-start')
  expect(getComputedStyle(teamSubmit).opacity).toBe('0.42')
  expect(getComputedStyle(create).textDecorationLine).toBe('underline')
  const textBox = (el: Element) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect() }
  const noTeamText = textBox(team.querySelector('.gg-team-auth-mode > span')!)
  const createText = textBox(create)
  const personalText = textBox(personal.element())
  expect([noTeamText.x, createText.x, personalText.x]).toEqual([24, 24, 284])
  expect(createText.top - noTeamText.top).toBe(48)
  // Chromium's Range box differs slightly from the Android glyph ink measured on the draft.
  expect(Math.abs(createText.top - 353)).toBeLessThanOrEqual(2)
  expect(Math.abs(personalText.top - 647)).toBeLessThanOrEqual(2)
  expect(create.getBoundingClientRect().left).toBe(teamBox.left)
  expect(personal.element().getBoundingClientRect().right).toBe(332)
  expect(personal.element().getBoundingClientRect().top).toBeGreaterThan(create.getBoundingClientRect().top)
  if (import.meta.env.VITE_PHONE_2694_D_CAPTURE) {
    await document.fonts.ready
    await page.screenshot({ path: '__screenshots__/phone-2694-D/F69-team.png', animations: 'disabled' })
  }
  await personal.click()
  await expect.element(page.getByRole('alert')).toHaveTextContent(i18n.t('auth.sessionExpired', { ns: 'main' }))
})

// @@@phone-keyboard-inset - The login page is outside the product's shell: it ends above the keyboard itself and scrolls,
// so Continue under the email field can be reached (iOS 390x778 with a 335 keyboard: Continue was at 441–485).
it('the native phone login ends above the keyboard and its Continue can be scrolled above it', async () => {
  hostState.kind = 'capacitor'
  native.on = true
  await page.viewport(390, 778)
  root.render(<LoginPage />)
  await until('the real login form is ready', () => !!host.querySelector('input[type="email"]'))
  await act(async () => {
    window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible: true, inset: 335, duration: 0, easing: 'linear', phase: 'settled' }))
  })
  const keyboardTop = 778 - 335
  expect(host.querySelector('.gugu-auth-page')!.getBoundingClientRect().bottom).toBe(keyboardTop)
  const submit = host.querySelector('button[type="submit"]')!
  submit.scrollIntoView({ block: 'nearest' })
  expect(submit.getBoundingClientRect().bottom).toBeLessThanOrEqual(keyboardTop)
})
