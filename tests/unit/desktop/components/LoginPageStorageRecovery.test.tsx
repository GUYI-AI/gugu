// @vitest-environment jsdom
import { act, type FormHTMLAttributes, type PropsWithChildren } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LoginPage } from '@/pages/LoginPage'
import main from '@/i18n/locales/en-US/main'
import { pressSystemBack } from '../../../support/systemBack'

const fixture = vi.hoisted(() => ({
  request: vi.fn(), verify: vi.fn(), admit: vi.fn(), begin: vi.fn(),
  rejectedSubmits: [] as unknown[], mobile: false,
}))
vi.mock('@/lib/auth', () => ({ authService: { requestLoginOtp: fixture.request, verifyLoginOtp: fixture.verify } }))
vi.mock('@/lib/sessionCoordinator', () => ({
  sessionCoordinator: { beginInteractiveLogin: fixture.begin, acceptInteractiveSession: fixture.admit },
}))
vi.mock('@/lib/googleLogin', () => {
  const idle = { phase: 'idle', busy: false }
  return { googleLogin: { available: false, getSnapshot: () => idle, subscribe: () => () => undefined } }
})
vi.mock('@/pages/login/AuthBrandMotion', () => ({ AuthBrandMotion: () => null }))
vi.mock('@/pages/login/signupConsentRuntime', () => ({ signupConsentAdapter: { enabled: false } }))
vi.mock('@/hooks/useMobileShell', () => ({ useMobileShell: () => fixture.mobile }))
vi.mock('@/hooks/usePrefersReducedMotion', () => ({ usePrefersReducedMotion: () => true }))
vi.mock('react-i18next', async (importOriginal) => {
  const { default: catalog } = await import('@/i18n/locales/en-US/main')
  return {
    ...await importOriginal<typeof import('react-i18next')>(),
    Trans: () => null,
    useTranslation: () => ({
      i18n: { resolvedLanguage: 'en-US' },
      t: (key: string, values?: Record<string, unknown>) => {
        const copy = key.split('.').reduce<unknown>((value, segment) =>
          typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[segment] : undefined, catalog)
        return typeof copy === 'string' ? copy.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values?.[name] ?? '')) : key
      },
    }),
  }
})
vi.mock('framer-motion', async () => {
  const { createElement } = await import('react')
  type Form = FormHTMLAttributes<HTMLFormElement> & { initial?: unknown; animate?: unknown; transition?: unknown }
  return {
    AnimatePresence: ({ children }: PropsWithChildren) => children,
    // Keep the real form and React events; capture the old rejected callback without leaking it past this test.
    motion: { form: ({ initial: _initial, animate: _animate, transition: _transition, onSubmit, ...props }: Form) =>
      createElement<FormHTMLAttributes<HTMLFormElement>, HTMLFormElement>('form', { ...props, onSubmit: (event) => {
        void Promise.resolve(onSubmit?.(event)).catch(cause => fixture.rejectedSubmits.push(cause))
      } })
    },
  }
})

let host: HTMLElement
let root: Root
const input = (selector: string) => host.querySelector<HTMLInputElement>(selector)!
const email = () => input('input[type="email"]')
const digits = () => input('[autocomplete="one-time-code"]')
const submit = () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!
const action = (label: string) => [...host.querySelectorAll('button')].find(button => button.textContent === label)!
const alert = () => host.querySelector('[role="alert"]')?.textContent

async function type(field: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function click(button: HTMLButtonElement) { await act(async () => { button.click() }) }
async function requestCode(address: string) { await type(email(), address); await click(submit()) }
const changeEmail = () => action(main.auth.changeEmail)
const resend = () => action(main.auth.resend)

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  fixture.rejectedSubmits.length = 0
  fixture.mobile = false
  fixture.request.mockReset().mockResolvedValue({ success: true })
  fixture.verify.mockReset()
  fixture.admit.mockReset().mockResolvedValue(undefined)
  fixture.begin.mockReset().mockReturnValueOnce(12).mockReturnValueOnce(13)
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root.render(<LoginPage />) })
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })

it('unlocks a valid OTP after local save rejects and lets the person resend or change email', async () => {
  let fail!: (error: Error) => void
  const persistence = new Promise<void>((_, reject) => { fail = reject })
  const accepted = { user: { id: 'own-synthetic-profile' } }
  const address = 'synthetic@example.test'
  fixture.verify.mockResolvedValueOnce({ success: true, session: accepted })
  fixture.admit.mockReturnValueOnce(persistence)
  await requestCode(address)
  await type(digits(), '872413')
  await click(submit())
  expect(fixture.verify).toHaveBeenCalledExactlyOnceWith(address, '872413')
  expect(fixture.admit).toHaveBeenCalledExactlyOnceWith(12, accepted)
  expect(submit().disabled).toBe(true)
  expect(changeEmail().disabled).toBe(true)

  await act(async () => { fail(new Error('synthetic disk EIO detail')) })
  expect(submit().disabled, 'a rejected local save must release the stuck loading state').toBe(false)
  expect(submit().textContent).toBe(main.auth.retry)
  expect(alert()).toBe(main.auth.sessionStorageFailed)
  expect(host.textContent).not.toContain('synthetic disk EIO detail')
  expect(changeEmail().disabled).toBe(false)
  expect(fixture.rejectedSubmits).toEqual([])

  const cooldown = action(main.auth.resendCountdown.replace('{{seconds}}', '60'))
  expect(cooldown.disabled).toBe(true)
  await act(async () => { vi.advanceTimersByTime(60_000) })
  expect(resend().disabled).toBe(false)
  await click(resend())
  expect(fixture.request.mock.calls).toEqual([[address], [address]])
  await click(changeEmail())
  expect(email()).not.toBeNull()

  const otherAddress = 'another@example.test'
  const next = { user: { id: 'another-synthetic-profile' } }
  fixture.verify.mockResolvedValueOnce({ success: true, session: next })
  await requestCode(otherAddress)
  await type(digits(), '941375')
  await click(submit())
  expect(fixture.verify).toHaveBeenLastCalledWith(otherAddress, '941375')
  expect(fixture.admit).toHaveBeenLastCalledWith(13, next)
  expect(alert()).toBeUndefined()
  expect(submit().disabled).toBe(false)
})

it('keeps rejected digits distinct and never accepts a session for an invalid OTP', async () => {
  fixture.verify.mockResolvedValueOnce({ success: false, otpRejected: true })
  await requestCode('synthetic@example.test')
  await type(digits(), '872413')
  await click(submit())
  expect(fixture.admit).not.toHaveBeenCalled()
  expect(alert()).toBe(main.auth.otpCheckDigits)
  expect(submit().textContent).toBe(main.auth.retry)
  expect(changeEmail().disabled).toBe(false)
})

it('focuses the code field once a code is sent, and again after a resend', async () => {
  await requestCode('synthetic@example.test')
  expect(document.activeElement).toBe(digits())
  await act(async () => { vi.advanceTimersByTime(60_000) })
  const button = resend()
  button.focus()
  await click(button)
  expect(document.activeElement).toBe(digits())
})

it('takes the phone back key from the code step to the email step, and leaves the email step to the app', async () => {
  fixture.mobile = true
  await act(async () => { root.render(<LoginPage key="phone" />) })
  expect(await pressSystemBack(), 'the first page: back is the app\'s own (exit)').toBe(false)
  await requestCode('synthetic@example.test')
  expect(digits()).not.toBeNull()
  expect(await pressSystemBack()).toBe(true)
  expect(digits()).toBeNull()
  expect(email().value).toBe('synthetic@example.test')
})
