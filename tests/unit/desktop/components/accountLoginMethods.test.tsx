// @vitest-environment jsdom
import { act, createElement } from 'react'
import type { User } from '@supabase/supabase-js'
import { afterEach, expect, it, vi } from 'vitest'
import { notifyManager as readModelNotify } from '@tanstack/react-query'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'
import { followRendererSession, queryClient } from '../../../../apps/desktop/src/lib/replica'
import { chooseOption, createReactHarness, selectNamed, typeInto } from '../../../support/testHarness'
import { AccountLoginMethods } from '../../../../apps/desktop/src/components/settings/AccountLoginMethods'

const state = vi.hoisted(() => ({
  user: null as User | null, pending: false, finish: vi.fn(), t: (key: string) => key,
  request: vi.fn(), verify: vi.fn(), change: vi.fn(), confirm: vi.fn(), unlink: vi.fn(), link: vi.fn(),
  changePhone: vi.fn(), confirmPhone: vi.fn(),
}))
vi.mock('react-i18next', async original => ({ ...await original<object>(), useTranslation: () => ({ t: state.t }) }))
vi.mock('../../../../apps/desktop/src/i18n/registerSettingsCatalog', () => ({}))
vi.mock('../../../../apps/desktop/src/lib/authErrors', () => ({ userVisibleAuthError: String }))
vi.mock('../../../../apps/desktop/src/lib/phoneAuth', () => ({ SmsRefused: class extends Error {} }))
vi.mock('../../../../apps/desktop/src/lib/accountLinkingAdapter', () => ({
  createAccountLinking: () => ({
    read: async () => state.user, dispose: () => {}, hasPendingUnlink: () => state.pending, finishUnlink: state.finish,
    requestVerification: state.request, verifyCode: state.verify, changeEmail: state.change, confirmEmail: state.confirm,
    unlinkGoogle: state.unlink, linkGoogle: state.link,
    changePhone: state.changePhone, confirmPhone: state.confirmPhone,
  }),
  accountGoogleAvailable: () => true,
  cancelAccountGoogle: async () => {},
}))

let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => {
  harness?.cleanup(); harness = undefined; state.pending = false
  for (const mock of [state.finish, state.request, state.verify, state.change, state.confirm, state.unlink, state.link,
    state.changePhone, state.confirmPhone]) mock.mockReset()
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

async function openMethods(providers: string[], mobile = false) {
  state.user = signedInUser(providers)
  harness = createReactHarness()
  queryClient.clear()
  followRendererSession('SIGNED_IN', 'alice')
  const onEmailChanged = vi.fn()
  await harness.render(createElement(AccountLoginMethods, { userId: 'alice', mobile, onEmailChanged }))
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
  expect(state.verify).toHaveBeenCalledExactlyOnceWith('email', '123456')

  await typeInto(host.querySelector<HTMLInputElement>('#account-new-email')!, 'new@example.test')
  await clickAction(host, 'sendCode')
  expect(state.change).toHaveBeenCalledExactlyOnceWith('new@example.test')
  const source = () => selectNamed('loginMethods.codeSource').textContent
  const confirmation = () => host.querySelector<HTMLInputElement>('#account-email-code')!
  await typeInto(confirmation(), '111111')
  await chooseOption('loginMethods.codeSource', 'loginMethods.currentEmailSource')
  expect(confirmation().value).toBe('')
  await typeInto(confirmation(), '222222')
  await clickAction(host, 'confirmEmail')
  expect(state.confirm).toHaveBeenNthCalledWith(1, 'new@example.test', '222222', 'alice@example.test')
  expect(source()).toBe('loginMethods.newEmailSource')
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

it('offers no phone row where the server declares no phone sign-in', async () => {
  const { host } = await openMethods(['email'])
  expect(host.textContent).not.toContain('loginMethods.phone')
  expect(host.textContent).not.toContain('loginMethods.introWithPhone')
})

it('adds a phone number to an email account after verifying by email', async () => {
  resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(['phone_sign_in']) })
  const { host, onEmailChanged } = await openMethods(['email'])
  expect(host.textContent).toContain('loginMethods.unlinked')
  expect(host.textContent).toContain('loginMethods.introWithPhone')
  await clickAction(host, 'linkPhone')
  await clickAction(host, 'sendCode')
  await typeInto(host.querySelector<HTMLInputElement>('#account-verify-code')!, '111111')
  await clickAction(host, 'verify')
  expect(state.verify).toHaveBeenCalledWith('email', '111111')
  await typeInto(host.querySelector<HTMLInputElement>('#account-new-phone')!, '13800138000')
  expect(host.querySelector<HTMLInputElement>('#account-new-phone')!.value).toBe('138 0013 8000')
  await clickAction(host, 'sendCode')
  expect(state.changePhone).toHaveBeenCalledWith('13800138000')
  await typeInto(host.querySelector<HTMLInputElement>('#account-phone-code')!, '222222')
  state.confirmPhone.mockImplementation(async () => { state.user = { ...signedInUser(['email', 'phone']), phone: '8613800138000' } })
  await clickAction(host, 'confirmPhone')
  expect(state.confirmPhone).toHaveBeenCalledWith('13800138000', '222222')
  expect(host.textContent).toContain('+86 138 0013 8000')
  expect(host.textContent).toContain('loginMethods.changePhone')
  expect(onEmailChanged).toHaveBeenCalledWith('alice@example.test')
})

it('shows an account made by phone its number alone, verified by text message', async () => {
  resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(['phone_sign_in']) })
  // server-login gives such an account a machine alias, which is not an address to show.
  state.user = { ...signedInUser(['phone']), email: 'alice@machine.gugu.invalid', phone: '8613800138000', app_metadata: { provider: 'phone' } }
  harness = createReactHarness()
  queryClient.clear(); followRendererSession('SIGNED_IN', 'alice')
  await harness.render(createElement(AccountLoginMethods, { userId: 'alice', onEmailChanged: vi.fn() }))
  const host = harness.container
  expect(host.textContent).not.toContain('machine.gugu.invalid')
  expect(host.textContent).not.toContain('Google')
  expect(host.textContent).not.toContain('loginMethods.changeEmail')
  await clickAction(host, 'changePhone')
  await clickAction(host, 'sendCode')
  expect(state.request).toHaveBeenCalledExactlyOnceWith('sms')
})

it.each([
  { server: 'the service this build ships with', own: null, offered: true },
  { server: 'a server the person typed', own: { url: 'https://own.example.test', anonKey: 'anon' }, offered: false },
])('offers Google linking only where Google exists: $server', async ({ own, offered }) => {
  vi.stubGlobal('guguOwnServer', own)
  try {
    const { host } = await openMethods(['email'])
    expect(host.textContent).toContain('loginMethods.changeEmail')
    expect(host.textContent!.includes('loginMethods.linkGoogle')).toBe(offered)
    expect(host.textContent!.includes('Google')).toBe(offered)
    expect(host.textContent!.includes('loginMethods.intro')).toBe(offered)
  } finally { vi.unstubAllGlobals() }
})

it('shows a masked email with its action in one phone row without repeating the page heading', async () => {
  const { host } = await openMethods(['email'], true)
  expect(host.textContent).not.toContain('loginMethods.title')
  expect(host.textContent).not.toContain('loginMethods.intro')
  const row = host.querySelector('.gg-settings-row')
  expect(row?.textContent).toContain('a · · · @example.test')
  expect(row?.textContent).not.toContain('alice@example.test')
  expect(row?.querySelector('button')?.textContent).toBe('loginMethods.changeEmail')
  await clickAction(host, 'changeEmail')
  expect(host.textContent).toContain('loginMethods.verifyNote')
})
