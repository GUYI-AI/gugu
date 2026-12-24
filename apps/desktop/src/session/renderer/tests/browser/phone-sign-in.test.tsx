import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { i18n } from '@/i18n'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'

const host_ = vi.hoisted(() => ({ kind: 'electron' as 'capacitor' | 'electron' }))
const sms = vi.hoisted(() => ({ signInWithOtp: vi.fn(), verifyOtp: vi.fn(), accept: vi.fn() }))
vi.mock('@gugu/core/shared/region', () => ({ CN_BUILD: true }))
vi.mock('@/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/platform')>()
  return { ...actual, platform: { ...actual.platform, get kind() { return host_.kind } } }
})
vi.mock('@/lib/supabase', async (original) => ({ ...await original<object>(), supabase: { auth: sms } }))
vi.mock('@/lib/auth', () => ({ authService: {} }))
vi.mock('@/lib/sessionCoordinator', () => ({ sessionCoordinator: { beginInteractiveLogin: () => 1, acceptInteractiveSession: sms.accept } }))
const googleIdle = { phase: 'idle', busy: false }
vi.mock('@/lib/googleLogin', () => ({ googleLogin: { available: false, subscribe: () => () => {}, getSnapshot: () => googleIdle } }))
const { LoginPage } = await import('@/pages/LoginPage')

let root: Root, host: HTMLDivElement
const main = (key: string, values?: object) => i18n.t(key, { ns: 'main', ...values }) as string
const input = () => host.querySelector<HTMLInputElement>('.gugu-auth-form:last-of-type input')!
const submit = () => host.querySelector<HTMLButtonElement>('.gugu-auth-form:last-of-type button[type="submit"]')!
const alert = () => host.querySelector('[role="alert"]')?.textContent ?? ''
const shot = (name: string) => page.screenshot({ path: `__screenshots__/phone-sign-in-${name}.png` })

beforeAll(async () => { await i18n.changeLanguage('zh-CN') })
beforeEach(async () => {
  host_.kind = 'electron'
  sms.signInWithOtp.mockReset().mockResolvedValue({ error: null })
  sms.verifyOtp.mockReset()
  sms.accept.mockReset().mockResolvedValue(undefined)
  await page.viewport(1180, 820)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { root.unmount(); host.remove(); document.documentElement.removeAttribute('data-theme') })

async function open() {
  root.render(<LoginPage />)
  await until('the phone form is there', () => !!host.querySelector('input[type="tel"]'))
}
async function askFor(number: string) {
  await userEvent.fill(input(), number)
  await userEvent.click(submit())
}

it('asks for a phone number only, then signs in with the code sent to it', async () => {
  const session = { access_token: 'a' }
  sms.verifyOtp.mockResolvedValue({ data: { session, user: { id: 'u1' } }, error: null })
  await open()
  expect(host.querySelectorAll('input[type="email"], .gugu-auth-google, .gugu-auth-divider, .gg-own-line')).toHaveLength(0)
  expect(submit().disabled).toBe(true)
  await shot('desktop-light')
  await userEvent.fill(input(), '+86 138-0013-8000')
  expect(input().value).toBe('138 0013 8000')
  await userEvent.click(submit())
  await until('the code step is there', () => !!host.querySelector('#gugu-auth-otp'))
  expect(sms.signInWithOtp).toHaveBeenCalledExactlyOnceWith({ phone: '+8613800138000', options: { channel: 'sms' } })
  expect(host.textContent).toContain(main('auth.phone.sentTo', { phone: '138 0013 8000' }))
  expect(host.textContent).toContain(main('auth.resendCountdown', { seconds: 60 }))
  await until('the email-less code form is the only one', () => host.querySelectorAll('.gugu-auth-form').length === 1)
  await shot('code')
  await userEvent.fill(input(), '123456')
  await userEvent.click(submit())
  await until('the session is taken', () => sms.accept.mock.calls.length === 1)
  expect(sms.verifyOtp).toHaveBeenCalledExactlyOnceWith({ phone: '+8613800138000', token: '123456', type: 'sms' })
  expect(sms.accept).toHaveBeenCalledWith(1, session)
})

it('says a wrong or expired code is one, and keeps the step', async () => {
  sms.verifyOtp.mockResolvedValue({ data: {}, error: { code: 'otp_expired', message: 'Token has expired or is invalid', status: 403 } })
  await open()
  await askFor('13800138000')
  await until('the code step is there', () => !!host.querySelector('#gugu-auth-otp'))
  await userEvent.fill(input(), '000000')
  await userEvent.click(submit())
  await until('the refusal shows', () => alert() !== '')
  expect(alert()).toContain(main('auth.phone.codeRejected'))
  expect(host.querySelector('#gugu-auth-otp')).not.toBeNull()
  expect(sms.accept).not.toHaveBeenCalled()
})

for (const [name, error, key, values] of [
  ['the minute between two codes', { status: 429, code: 'unknown', message: 'sms_rate_limited:45' }, 'auth.phone.tooSoon', { seconds: 45 }],
  ['the daily limit', { status: 429, code: 'unknown', message: 'sms_rate_limited:18000' }, 'auth.phone.limitHours', { hours: 5 }],
  ['a longer wait', { status: 429, code: 'unknown', message: 'sms_rate_limited:600' }, 'auth.phone.limitMinutes', { minutes: 10 }],
  ["GoTrue's own interval", { status: 429, code: 'over_sms_send_rate_limit', message: 'For security purposes, you can only request this after 30 seconds.' }, 'auth.phone.tooSoon', { seconds: 30 }],
  ['a number that cannot be texted', { status: 400, code: 'unknown', message: 'phone_not_supported' }, 'auth.phone.invalid', {}],
  ['no SMS going out', { status: 500, code: 'unknown', message: 'sms_unavailable' }, 'auth.phone.smsUnavailable', {}],
  ['a banned account', { status: 403, code: 'user_banned', message: 'User is banned' }, 'auth.phone.banned', {}],
] as const) it(`tells ${name} on the number step`, async () => {
  sms.signInWithOtp.mockResolvedValue({ error })
  await open()
  await askFor('13800138000')
  await until('the refusal shows', () => alert() !== '')
  expect(alert()).toContain(main(key, values))
  expect(host.querySelector('#gugu-auth-otp')).toBeNull()
})

it('does not send to a number that is not a mainland mobile', async () => {
  await open()
  await askFor('12000000000')
  await until('the refusal shows', () => alert() !== '')
  expect(alert()).toContain(main('auth.phone.invalid'))
  expect(sms.signInWithOtp).not.toHaveBeenCalled()
})

for (const theme of ['light', 'dark']) it(`fits the phone, ${theme}`, async () => {
  host_.kind = 'capacitor'
  document.documentElement.setAttribute('data-theme', theme)
  await page.viewport(390, 844)
  await open()
  await userEvent.fill(input(), '13800138000')
  const field = input().getBoundingClientRect()
  expect(field.right).toBeLessThanOrEqual(390)
  expect(host.querySelector('.gugu-auth-phone > span')!.getBoundingClientRect().right).toBeLessThan(field.left + parseFloat(getComputedStyle(input()).paddingLeft))
  await shot(`phone-${theme}`)
})
