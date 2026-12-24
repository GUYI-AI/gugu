import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { i18n } from '@/i18n'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'

vi.mock('@/lib/auth', () => ({ authService: {} }))
vi.mock('@/lib/sessionCoordinator', () => ({ sessionCoordinator: {} }))
vi.mock('@/lib/googleLogin', () => ({ googleLogin: {
  available: true, subscribe: () => () => {}, getSnapshot: () => idle,
} }))
const idle = { phase: 'idle', busy: false }
const { LoginPage } = await import('@/pages/LoginPage')
let host: HTMLDivElement, root: Root
const rect = (node: Element) => {
  const value = node.getBoundingClientRect()
  return { x: value.x, y: value.y, width: value.width, height: value.height }
}

beforeAll(async () => { await i18n.changeLanguage('zh-CN') })
afterEach(() => { root?.unmount(); host?.remove(); vi.unstubAllGlobals(); document.documentElement.removeAttribute('data-theme') })

for (const theme of ['light', 'dark']) it(`shows both sign-in methods on the first frame: ${theme}`, async () => {
  const desktop = theme === 'light'
  await page.viewport(desktop ? 1080 : 412, desktop ? 760 : 800)
  document.documentElement.setAttribute('data-theme', theme)
  const request = vi.fn(async (input: RequestInfo | URL) => {
    expect(String(input)).not.toContain('/auth/v1/settings')
    throw new Error('Unexpected login startup request')
  })
  vi.stubGlobal('fetch', request)
  host = document.createElement('div'); document.body.append(host)
  root = createRoot(host)
  flushSync(() => root.render(<LoginPage />))
  expect(host.querySelector('input[type=email]')).not.toBeNull()
  const button = host.querySelector<HTMLButtonElement>('.gugu-auth-google')!
  expect(button).not.toBeNull()
  expect(button.disabled).toBe(false)
  expect(host.querySelector('.gugu-auth-divider')).not.toBeNull()
  if (desktop) {
    const card = host.querySelector('.gugu-auth-shell')!
    expect(rect(card)).toEqual({ x: 0, y: 0, width: innerWidth, height: innerHeight })
    const brand = rect(host.querySelector('.gugu-auth-brand')!)
    expect(brand.x).toBe(0)
    expect(brand.y).toBe(0)
    expect(brand.height).toBe(innerHeight)
    expect(rect(host.querySelector('.gugu-auth-motion')!)).toEqual(brand)
  }
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  expect(request).not.toHaveBeenCalled()
})

it('offers only the email over a signed-in window, where Google sign-in cannot run', async () => {
  host = document.createElement('div'); document.body.append(host)
  root = createRoot(host)
  flushSync(() => root.render(<LoginPage overWindow />))
  expect(host.querySelector('input[type=email]')).not.toBeNull()
  expect(host.querySelectorAll('.gugu-auth-google, .gugu-auth-divider')).toHaveLength(0)
})

for (const theme of ['light', 'dark']) it(`keeps the real login controls mounted across the single-column breakpoint, ${theme}`, async () => {
  document.documentElement.setAttribute('data-theme', theme)
  await page.viewport(719, 800)
  host = document.createElement('div'); document.body.append(host)
  root = createRoot(host); root.render(<LoginPage />)
  await until('email is available at the breakpoint', () => host.querySelector('input[type=email]') !== null)
  const email = host.querySelector('input[type=email]')
  for (const width of [719, 720, 719]) {
    await page.viewport(width, 800)
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    expect(host.querySelector('input[type=email]')).toBe(email)
    expect(host.querySelectorAll('.gugu-auth-google, .gugu-auth-divider')).toHaveLength(2)
    expect(getComputedStyle(host.querySelector('.gugu-auth-brand')!).display === 'none').toBe(width < 720)
    const button = rect(host.querySelector('.gugu-auth-google')!)
    const drag = host.querySelector('.gugu-auth-window-drag')!
    // Electron composes drag/no-drag rectangles in document order, independently of z-index.
    // The two no-drag content columns must precede the title strip, or they subtract all of it.
    const shell = host.querySelector('.gugu-auth-shell')!
    expect(shell.compareDocumentPosition(drag) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
    expect(drag.parentElement).toBe(shell.parentElement)
    expect(getComputedStyle(drag).display === 'none').toBe(width < 720)
    if (width >= 720) {
      const strip = rect(drag)
      expect(strip.x).toBe(0)
      expect(strip.width).toBe(width)
      expect(button.y).toBeGreaterThanOrEqual(strip.y + strip.height)
    }
    expect(button.x).toBeGreaterThanOrEqual(0)
    expect(button.x + button.width).toBeLessThanOrEqual(width)
    expect(document.documentElement.scrollWidth).toBe(width)
  }
})
