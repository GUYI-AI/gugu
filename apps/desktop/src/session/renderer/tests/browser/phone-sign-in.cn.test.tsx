import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { i18n } from '@/i18n'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'

const host_ = vi.hoisted(() => ({ kind: 'electron' as 'capacitor' | 'electron' }))
const sms = vi.hoisted(() => ({ signInWithOtp: vi.fn(), verifyOtp: vi.fn(), accept: vi.fn(), updateUser: vi.fn() }))
vi.mock('@/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/platform')>()
  return { ...actual, platform: { ...actual.platform, get kind() { return host_.kind } } }
})
vi.mock('@/lib/supabase', async (original) => ({ ...await original<object>(), supabase: { auth: sms } }))
vi.mock('@/lib/auth', () => ({ authService: {} }))
vi.mock('@/lib/sessionCoordinator', () => ({ sessionCoordinator: { beginInteractiveLogin: () => 1, acceptInteractiveSession: sms.accept } }))
const googleIdle = { phase: 'idle', busy: false }
vi.mock('@/lib/googleLogin', () => ({ googleLogin: { available: false, subscribe: () => () => {}, getSnapshot: () => googleIdle } }))
const phoneUser = { id: 'u1', email: '', phone: '8613800138000', app_metadata: { provider: 'phone' }, user_metadata: {}, identities: [] }
const linked = vi.hoisted(() => ({ user: null as null | object }))
vi.mock('@/lib/accountLinkingAdapter', () => ({ createAccountLinking: () => ({ read: async () => linked.user ?? phoneUser, dispose: () => {}, hasPendingUnlink: () => false }),
  accountGoogleAvailable: () => false, cancelAccountGoogle: async () => {} }))
const { LoginPage } = await import('@/pages/LoginPage')
const { AccountLoginMethods } = await import('@/components/settings/AccountLoginMethods')
const { followRendererSession } = await import('@/lib/replica')
await import('@/i18n/registerSettingsCatalog')
const { setCnConsentChecked } = await import('@/lib/account/cnConsent')
const { PersonalAccountDeletion } = await import('@/components/settings/accountDeletion/PersonalAccountDeletion')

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
  sms.updateUser.mockReset().mockResolvedValue({ error: null })
  sms.accept.mockReset().mockResolvedValue(undefined)
  await page.viewport(1180, 820)
  setCnConsentChecked(false)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { root.unmount(); host.remove(); document.documentElement.removeAttribute('data-theme') })

async function open() {
  root.render(<LoginPage />)
  await until('the phone form is there', () => !!host.querySelector('input[type="tel"]'))
}
const box = () => host.querySelector<HTMLInputElement>('[data-testid="cn-agree-check"]')!
async function askFor(number: string) {
  await userEvent.fill(input(), number)
  if (!box().checked) await userEvent.click(box())
  await userEvent.click(submit())
}

it('asks for a phone number only, then signs in with the code sent to it', async () => {
  const session = { access_token: 'a', user: { id: 'u1', user_metadata: {} } }
  sms.verifyOtp.mockResolvedValue({ data: { session, user: { id: 'u1' } }, error: null })
  await open()
  expect(host.querySelectorAll('input[type="email"], .gugu-auth-google, .gugu-auth-divider, .gg-own-line')).toHaveLength(0)
  expect(submit().disabled).toBe(true)
  await shot('desktop-light')
  await userEvent.fill(input(), '+86 138-0013-8000')
  expect(input().value).toBe('138 0013 8000')
  // Unticked, the button still answers, and nothing is sent.
  await userEvent.click(submit())
  await until('the box is asked for', () => alert() !== '')
  expect(alert()).toContain(main('auth.phone.agreeFirst'))
  expect(sms.signInWithOtp).not.toHaveBeenCalled()
  await userEvent.click(box())
  await until('ticking answers it', () => alert() === '')
  expect(host.querySelector('.gugu-auth-legal')).toBeNull()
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
  expect(sms.updateUser).toHaveBeenCalledExactlyOnceWith({ data: { cn_consent: { version: 'cn-1', accepted_at: expect.any(String) } } })
})

it('keeps the box ticked when the number is changed, and asks for it on the number step only', async () => {
  await open()
  await askFor('13800138000')
  await until('the code step is there', () => host.querySelector('#gugu-auth-otp') !== null && host.querySelectorAll('.gugu-auth-form').length === 1)
  expect(box()).toBeNull()
  await userEvent.click(page.getByRole('button', { name: main('auth.phone.change') }))
  await until('the number step is back', () => box() !== null)
  expect(box().checked).toBe(true)
})

it('forgets the tick with the page', async () => {
  await open()
  await userEvent.click(box())
  root.unmount()
  root = createRoot(host)
  await open()
  expect(box().checked).toBe(false)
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

for (const mobile of [false, true]) it(`shows a phone account its number on the account page, ${mobile ? 'phone' : 'desktop'}`, async () => {
  await page.viewport(mobile ? 390 : 760, 240)
  document.documentElement.setAttribute('data-theme', 'light')
  host.style.padding = '16px'
  host.style.background = 'var(--bg)'
  host.style.color = 'var(--fg)'
  followRendererSession('SIGNED_IN', 'u1')
  root.render(<AccountLoginMethods userId="u1" mobile={mobile} onEmailChanged={() => {}} />)
  await until('the number is read', () => host.textContent!.includes('+86'))
  expect(host.textContent).toContain(mobile ? '+86 138 **** 8000' : '+86 138 0013 8000')
  expect(host.querySelectorAll('button')).toHaveLength(0)
  await shot(`account-${mobile ? 'phone' : 'desktop'}`)
})

it('keeps the caret where a digit in the middle is corrected', async () => {
  await open()
  await userEvent.fill(input(), '13800138000')
  input().focus()
  input().setSelectionRange(5, 5)
  await userEvent.keyboard('{Backspace}5')
  expect(input().value).toBe('138 5013 8000')
  expect(input().selectionStart).toBe(5)
})

it('counts a short wait down and drops the message when it is over', async () => {
  sms.signInWithOtp.mockResolvedValue({ error: { status: 429, message: 'sms_rate_limited:2' } })
  await open()
  await askFor('13800138000')
  await until('the wait is told', () => alert().includes(main('auth.phone.tooSoon', { seconds: 2 })))
  await until('the message leaves with the wait', () => alert() === '')
})

it('asks for an SMS code, not an email one, to delete the account', async () => {
  const view = { phase: 'ready' as const, remainingCredits: null, waived: false, code: '', codeSent: false, error: '',
    onWaive: () => {}, onCode: () => {}, onResend: () => {}, onDelete: () => {}, onCheckResult: () => {}, onRetryLocal: () => {} }
  root.render(<PersonalAccountDeletion view={view} onCancel={() => {}} />)
  await until('the dialog is there', () => !!document.querySelector('input[autocomplete="one-time-code"]'))
  expect(document.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!.placeholder).toBe('短信验证码')
  await shot('deletion')
})

it('names no Google on the account page of an email account', async () => {
  linked.user = { id: 'u2', email: 'lin@example.com', app_metadata: { provider: 'email' }, user_metadata: {},
    identities: [{ provider: 'email', identity_data: { email: 'lin@example.com' } }] }
  await page.viewport(760, 320)
  document.documentElement.setAttribute('data-theme', 'light')
  host.style.padding = '16px'
  host.style.background = 'var(--bg)'
  host.style.color = 'var(--fg)'
  followRendererSession('SIGNED_IN', 'u2')
  root.render(<AccountLoginMethods userId="u2" onEmailChanged={() => {}} />)
  await until('the email is read', () => host.textContent!.includes('lin@example.com'))
  expect(host.textContent).not.toContain('Google')
  await shot('account-email')
  linked.user = null
})
