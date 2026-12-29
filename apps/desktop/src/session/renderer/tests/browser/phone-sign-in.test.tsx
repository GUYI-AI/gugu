import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { i18n } from '@/i18n'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'

const state = vi.hoisted(() => ({ request: vi.fn(), verify: vi.fn(), accept: vi.fn() }))
vi.mock('@/lib/auth', () => ({ authService: {} }))
vi.mock('@/lib/phoneAuth', () => ({ requestPhoneOtp: state.request, verifyPhoneOtp: state.verify }))
vi.mock('@/lib/sessionCoordinator', () => ({ sessionCoordinator: { beginInteractiveLogin: () => 1, acceptInteractiveSession: state.accept } }))
vi.mock('@/lib/googleLogin', () => ({ googleLogin: { available: true, subscribe: () => () => {}, getSnapshot: () => idle } }))
const idle = { phase: 'idle', busy: false }
const { LoginPage } = await import('@/pages/LoginPage')
let host: HTMLDivElement, root: Root

beforeAll(async () => { await i18n.changeLanguage('zh-CN') })
afterEach(() => { root?.unmount(); host?.remove(); resetInstallationCapabilitiesForTest(); state.request.mockReset(); state.verify.mockReset(); state.accept.mockReset() })

function mount(phone: boolean) {
  resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(phone ? ['phone_sign_in'] : []) })
  host = document.createElement('div'); document.body.append(host)
  root = createRoot(host)
  flushSync(() => root.render(<LoginPage />))
}
// A button by its accessible name: side by side the ways in show a short name and keep the sentence as theirs.
const button = (label: string) => [...host.querySelectorAll('button')].find(node => (node.getAttribute('aria-label') ?? node.textContent) === label)

it('offers no phone way where the server declares none', () => {
  mount(false)
  expect(button('用手机号登录')).toBeUndefined()
  expect(host.querySelector('input[type=email]')).not.toBeNull()
})

for (const width of [1080, 390]) it(`signs in with a number and its code, ${width}px`, async () => {
  await page.viewport(width, 800)
  state.request.mockResolvedValue({ success: true })
  state.verify.mockResolvedValue({ success: true, session: { user: { id: 'u' } } })
  state.accept.mockResolvedValue(undefined)
  mount(true)
  // The field and its button come first; Google and the phone stand side by side under them.
  const ways = [button('用 Google 登录')!, button('用手机号登录')!]
  expect(ways.map(node => node.textContent)).toEqual(['Google', '手机号'])
  const [google, number] = ways.map(node => node.getBoundingClientRect())
  expect(google.top).toBe(number.top)
  expect(google.top).toBeGreaterThan(button('继续')!.getBoundingClientRect().bottom)
  await userEvent.click(button('用手机号登录')!)
  expect(host.querySelector('input[type=email]')).toBeNull()
  expect(host.textContent).toContain('已有邮箱账号？')
  const input = host.querySelector<HTMLInputElement>('#gugu-auth-phone')!
  await userEvent.fill(input, '12345')
  await userEvent.click(button('继续')!)
  expect(host.textContent).toContain('请填写中国大陆手机号')
  expect(state.request).not.toHaveBeenCalled()
  await userEvent.fill(input, '13800138000')
  expect(input.value).toBe('138 0013 8000')
  await userEvent.click(button('继续')!)
  await until('the code step', () => !!host.querySelector('#gugu-auth-otp') && host.textContent!.includes('验证码已发送至 138 0013 8000'))
  expect(state.request).toHaveBeenCalledWith('13800138000')
  await userEvent.fill(host.querySelector<HTMLInputElement>('#gugu-auth-otp')!, '111111')
  await userEvent.click(button('登录')!)
  await until('the session is taken', () => state.accept.mock.calls.length === 1)
  expect(state.verify).toHaveBeenCalledWith('13800138000', '111111')
  expect(document.documentElement.scrollWidth).toBe(width)
})
