// @vitest-environment jsdom
import { act, createElement } from 'react'
import type { User } from '@supabase/supabase-js'
import { afterEach, expect, it, vi } from 'vitest'
import { notifyManager as readModelNotify } from '@tanstack/react-query'
import { followRendererSession, queryClient } from '../../../../apps/desktop/src/lib/replica'
import { createReactHarness, selectValue, typeInto } from '../../../support/testHarness'
import { AccountLoginMethods } from '../../../../apps/desktop/src/components/settings/AccountLoginMethods'

const state = vi.hoisted(() => ({
  user: null as User | null, pending: false, finish: vi.fn(), t: (key: string) => key,
  request: vi.fn(), verify: vi.fn(), change: vi.fn(), confirm: vi.fn(), unlink: vi.fn(), link: vi.fn(),
}))
vi.mock('react-i18next', async original => ({ ...await original<object>(), useTranslation: () => ({ t: state.t }) }))
vi.mock('../../../../apps/desktop/src/i18n/registerSettingsCatalog', () => ({}))
vi.mock('../../../../apps/desktop/src/lib/authErrors', () => ({ userVisibleAuthError: String }))
vi.mock('../../../../apps/desktop/src/lib/accountLinkingAdapter', () => ({
  createAccountLinking: () => ({
    read: async () => state.user, dispose: () => {}, hasPendingUnlink: () => state.pending, finishUnlink: state.finish,
    requestVerification: state.request, verifyEmail: state.verify, changeEmail: state.change, confirmEmail: state.confirm,
    unlinkGoogle: state.unlink, linkGoogle: state.link,
  }),
  accountGoogleAvailable: () => true,
  cancelAccountGoogle: async () => {},
}))

let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => {
  harness?.cleanup(); harness = undefined; state.pending = false
  for (const mock of [state.finish, state.request, state.verify, state.change, state.confirm, state.unlink, state.link]) mock.mockReset()
})

it.each([
  { providers: ['google'], emailOption: false, googleOption: true },
  { providers: ['email'], emailOption: true, googleOption: false },
  { providers: ['email', 'google'], emailOption: true, googleOption: true },
])('offers only existing identities for re-verification: $providers', async ({ providers, emailOption, googleOption }) => {
  state.user = {
    id: 'alice', email: 'alice@example.test', app_metadata: { provider: 'email' }, user_metadata: {}, aud: 'authenticated', created_at: '',
    identities: providers.map(provider => ({ id: provider, identity_id: provider, user_id: 'alice', provider,
      created_at: '', updated_at: '', identity_data: { email: provider === 'google' ? 'google@example.test' : 'alice@example.test' } })),
  }
  harness = createReactHarness()
  readModelNotify.setScheduler((callback) => { callback() }); queryClient.clear(); followRendererSession('SIGNED_IN', 'alice')
  await harness.render(createElement(AccountLoginMethods, { userId: 'alice', onEmailChanged: vi.fn() }))
  const buttons = () => Array.from(harness!.container.querySelectorAll('button'))
  const changeEmail = buttons().find(button => button.textContent === 'loginMethods.changeEmail')!
  await act(async () => { changeEmail.click() })
  expect(buttons().some(button => button.textContent === 'loginMethods.byEmail')).toBe(emailOption)
  expect(buttons().some(button => button.textContent === 'loginMethods.byGoogle')).toBe(googleOption)
  expect(buttons().some(button => button.textContent === 'loginMethods.sendCode')).toBe(emailOption)
  if (!googleOption) {
    harness.cleanup()
    state.pending = true
    harness = createReactHarness()
    readModelNotify.setScheduler((callback) => { callback() }); queryClient.clear(); followRendererSession('SIGNED_IN', 'alice')
  await harness.render(createElement(AccountLoginMethods, { userId: 'alice', onEmailChanged: vi.fn() }))
    const retry = buttons().find(button => button.textContent === 'loginMethods.retrySignOut')!
    expect(retry).toBeDefined()
    await act(async () => { retry.click() })
    expect(state.finish).toHaveBeenCalledOnce()
  }
})

function signedInUser(providers: string[]): User {
  return {
    id: 'alice', email: 'alice@example.test', app_metadata: { provider: 'email' }, user_metadata: {}, aud: 'authenticated', created_at: '',
    identities: providers.map(provider => ({
      id: provider, identity_id: provider, user_id: 'alice', provider, created_at: '', updated_at: '',
      identity_data: { email: provider === 'google' ? 'google@example.test' : 'alice@example.test' },
    })),
  }
}

async function openMethods(providers: string[]) {
  state.user = signedInUser(providers)
  harness = createReactHarness()
  queryClient.clear()
  followRendererSession('SIGNED_IN', 'alice')
  const onEmailChanged = vi.fn()
  await harness.render(createElement(AccountLoginMethods, { userId: 'alice', onEmailChanged }))
  return { host: harness.container, onEmailChanged }
}

async function clickAction(host: HTMLElement, key: string) {
  const button = [...host.querySelectorAll('button')].find(candidate => candidate.textContent === `loginMethods.${key}`)
  expect(button?.disabled).toBe(false)
  await act(async () => { button?.click() })
}

async function verifyExistingEmail(host: HTMLElement) {
  await clickAction(host, 'sendCode')
  await typeInto(host.querySelector<HTMLInputElement>('#account-verify-code')!, '123456')
  await clickAction(host, 'verify')
}

it('uses the selected address for each confirmation code and updates the displayed email after completion', async () => {
  state.change.mockResolvedValue({ email: 'new@example.test', complete: false })
  state.confirm.mockResolvedValueOnce({ complete: false, noticeSaved: true }).mockImplementationOnce(async () => {
    state.user = { ...signedInUser(['email']), email: 'new@example.test' }
    return { complete: true, noticeSaved: true }
  })
  const { host, onEmailChanged } = await openMethods(['email'])
  await clickAction(host, 'changeEmail')
  await verifyExistingEmail(host)
  expect(state.request).toHaveBeenCalledOnce()
  expect(state.verify).toHaveBeenCalledExactlyOnceWith('123456')

  await typeInto(host.querySelector<HTMLInputElement>('#account-new-email')!, 'new@example.test')
  await clickAction(host, 'sendCode')
  expect(state.change).toHaveBeenCalledExactlyOnceWith('new@example.test')
  const source = host.querySelector<HTMLSelectElement>('#account-code-source')!
  const confirmation = () => host.querySelector<HTMLInputElement>('#account-email-code')!
  await typeInto(confirmation(), '111111')
  await selectValue(source, 'current')
  expect(confirmation().value).toBe('')
  await typeInto(confirmation(), '222222')
  await clickAction(host, 'confirmEmail')
  expect(state.confirm).toHaveBeenNthCalledWith(1, 'new@example.test', '222222', 'alice@example.test')
  expect(source.value).toBe('new')
  expect(host.querySelector('[role="status"]')?.textContent).toBe('loginMethods.secondCode')

  await typeInto(confirmation(), '333333')
  await clickAction(host, 'confirmEmail')
  expect(state.confirm).toHaveBeenNthCalledWith(2, 'new@example.test', '333333', 'new@example.test')
  expect(onEmailChanged).toHaveBeenCalledExactlyOnceWith('new@example.test')
  expect(host.querySelector('#account-email-code')).toBeNull()
})

it('offers sign-out retry after an unlink commits but sign-out fails', async () => {
  state.unlink.mockImplementation(async () => {
    state.pending = true
    throw new Error('Sign-out is unavailable')
  })
  const { host } = await openMethods(['email', 'google'])
  await clickAction(host, 'unlinkGoogle')
  await verifyExistingEmail(host)
  await clickAction(host, 'confirmUnlink')
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Sign-out is unavailable')
  await clickAction(host, 'retrySignOut')
  expect(state.finish).toHaveBeenCalledOnce()
})

it('returns to the linked-account view with a notice when link notification fails', async () => {
  state.link.mockImplementation(async () => {
    state.user = signedInUser(['email', 'google'])
    return false
  })
  const { host, onEmailChanged } = await openMethods(['email'])
  await clickAction(host, 'linkGoogle')
  await verifyExistingEmail(host)
  expect(state.link).toHaveBeenCalledOnce()
  expect(onEmailChanged).toHaveBeenCalledExactlyOnceWith('alice@example.test')
  expect(host.querySelector('[role="status"]')?.textContent).toBe('loginMethods.noticeFailed')
  expect(host.textContent).toContain('google@example.test')
})

it.each(['', 'u-alice@machine.gugu.invalid'])('shows a phone account its number, never an address it did not give: %j', async email => {
  state.user = { id: 'alice', email, phone: '8613800138000', app_metadata: { provider: 'phone' }, user_metadata: {}, aud: 'authenticated', created_at: '', identities: [] }
  harness = createReactHarness()
  readModelNotify.setScheduler((callback) => { callback() }); queryClient.clear(); followRendererSession('SIGNED_IN', 'alice')
  await harness.render(createElement(AccountLoginMethods, { userId: 'alice', onEmailChanged: vi.fn() }))
  const text = () => harness!.container.textContent
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(text()).toContain('loginMethods.phone')
  expect(text()).toContain('+86 138 0013 8000')
  expect(text()).not.toContain('machine.gugu.invalid')
  expect(text()).not.toContain('loginMethods.email')
  expect(text()).not.toContain('Google')
  expect(harness.container.querySelectorAll('button')).toHaveLength(0)
  harness.cleanup()
  queryClient.clear(); followRendererSession('SIGNED_IN', 'alice')
  harness = createReactHarness()
  await harness.render(createElement(AccountLoginMethods, { userId: 'alice', mobile: true, onEmailChanged: vi.fn() }))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(text()).toContain('+86 138 **** 8000')
})
