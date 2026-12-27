// @vitest-environment jsdom
import { act, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clickElement, createReactHarness, chooseOption, typeInto } from '../../../support/testHarness'
import type { AuthUser } from '@/store/auth'
import { i18n } from '@/i18n'
import { clearViewState } from '@/lib/viewStateTable'
import { followRendererSession } from '@/lib/replica'
import { edition } from '@gugu/edition/renderer'
import { platform } from '@/platform'

const fixtures = vi.hoisted(() => ({
  updateNickname: vi.fn(),
  updateBio: vi.fn(),
  updateAvatar: vi.fn(),
  logout: vi.fn(),
  writeOccupation: vi.fn(),
  updateUser: vi.fn(),
}))

vi.mock('@/lib/auth', async original => ({ ...await original<typeof import('@/lib/auth')>(), authService: {
  updateNickname: fixtures.updateNickname,
  updateBio: fixtures.updateBio,
  updateAvatar: fixtures.updateAvatar,
} }))
vi.mock('@/lib/ownSettings', async () => {
  const { replica } = await import('@/lib/replica')
  return { ownSettings: replica({
    name: 'accountEditorFixture',
    scope: 'account',
    read: async () => ({ profile: { occupation: 'engineering' } }),
  }) }
})
vi.mock('@/lib/firstRun', async (original) => ({
  ...await original<typeof import('@/lib/firstRun')>(),
  writeOccupation: fixtures.writeOccupation,
}))
vi.mock('@/components/settings/AccountLoginMethods', () => ({ AccountLoginMethods: () => <div data-testid="personal-sign-in" /> }))
vi.mock('@/components/password/PasswordRecovery', () => ({ PasswordRecoveryGroup: () => null }))
vi.mock('@/components/settings/accountDeletion/AccountDeletionSettings', () => ({ AccountDeletionSettings: () => null }))
vi.mock('@/components/referralPreview/ReferralPreview', () => ({ ReferralAccountPreview: () => null }))
vi.mock('@renderer/features/settings/subscriptions/GuguSubscriptionRow', () => ({ GuguSubscriptionRow: () => null }))

const { AccountSection } = await import('@/components/settings/AccountSection')
const owner: AuthUser = { id: 'account-editor', email: 'person@example.test', nickname: 'Person', bio: 'Old bio' }
const editKey = { conversation: '', panel: 'settings/account', persist: false }
function Editor() {
  const [user, setUser] = useState(owner)
  return <AccountSection user={user} logout={fixtures.logout}
    updateUser={(userId, fields) => { fixtures.updateUser(userId, fields); setUser(current => ({ ...current, ...fields })) }} />
}

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  vi.resetAllMocks()
  fixtures.updateNickname.mockResolvedValue({ success: true })
  fixtures.updateBio.mockResolvedValue({ success: true })
  fixtures.updateAvatar.mockResolvedValue({ success: true, avatarUrl: 'avatar.png' })
  fixtures.logout.mockResolvedValue({ success: true })
  fixtures.writeOccupation.mockResolvedValue(undefined)
  followRendererSession('SIGNED_IN', owner.id)
  clearViewState(editKey)
  harness = createReactHarness()
})
afterEach(() => { harness.cleanup(); clearViewState(editKey) })

function input(selector: string): HTMLInputElement {
  const field = harness.container.querySelector<HTMLInputElement>(selector)
  if (!field) throw new Error(`Missing input ${selector}`)
  return field
}

function button(key: string, ns = 'settings'): HTMLButtonElement {
  const label = i18n.t(key, { ns })
  const found = [...harness.container.querySelectorAll('button')].find(node => node.textContent?.trim() === label)
  if (!found) throw new Error(`Missing button ${key}`)
  return found
}

const enter = (field: HTMLInputElement, isComposing = false) => act(async () => {
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing }))
})

it('ignores composition Enter and saves the edited name and bio in order', async () => {
  await harness.render(<Editor />)
  const name = input('#settings-account-name')
  await typeInto(name, '  Updated  ')
  await typeInto(input('#settings-account-bio'), '  Updated bio  ')
  await enter(name, true)
  expect(fixtures.updateNickname).not.toHaveBeenCalled()
  await enter(name)
  expect(fixtures.updateNickname).toHaveBeenCalledExactlyOnceWith(owner.id, 'Updated')
  expect(fixtures.updateBio).toHaveBeenCalledExactlyOnceWith(owner.id, '  Updated bio  ')
  expect(fixtures.updateNickname.mock.invocationCallOrder[0]).toBeLessThan(fixtures.updateBio.mock.invocationCallOrder[0])
  expect(fixtures.updateUser).toHaveBeenCalledExactlyOnceWith(owner.id, { nickname: 'Updated', bio: 'Updated bio' })
  expect(name.value).toBe('Updated')
  expect(button('account.save').disabled).toBe(true)
})

it('rejects a blank name without applying profile changes', async () => {
  await harness.render(<Editor />)
  await typeInto(input('#settings-account-name'), '  ')
  await clickElement(button('account.save'))
  expect(harness.container.querySelector('[role="alert"]')?.textContent).toBe(i18n.t('account.nameRequired', { ns: 'settings' }))
  expect(fixtures.updateNickname).not.toHaveBeenCalled()
  expect(fixtures.updateUser).not.toHaveBeenCalled()
})

it('offers the occupation editor to an account an organization manages too', async () => {
  vi.spyOn(edition.account, 'useManaged').mockReturnValue(true)
  await harness.render(<Editor />)
  expect(harness.container.querySelector('#settings-account-occupation')).not.toBeNull()
})

it('shows the personal sign-in methods unless the edition puts others in their place', async () => {
  const shown = (testId: string) => harness.container.querySelector(`[data-testid="${testId}"]`) !== null
  await harness.render(<Editor />)
  expect(shown('personal-sign-in')).toBe(true)

  const own = edition.account.SignInSection
  edition.account.SignInSection = () => <div data-testid="other-sign-in" />
  try {
    await harness.render(<Editor key="other" />)
    expect([shown('other-sign-in'), shown('personal-sign-in')]).toEqual([true, false])
  } finally { edition.account.SignInSection = own }
})

it('requires a description before saving a custom occupation', async () => {
  await harness.render(<Editor />)
  await chooseOption(i18n.t('account.occupation', { ns: 'settings' }), i18n.t('firstRun.occupation.other', { ns: 'main' }))
  const other = input('[data-testid="settings-account-occupation-other"]')
  expect(other.getAttribute('aria-invalid')).toBe('true')
  await clickElement(button('account.save'))
  expect(fixtures.writeOccupation).not.toHaveBeenCalled()
  await typeInto(other, 'Editing')
  await enter(other)
  expect(fixtures.writeOccupation).toHaveBeenCalledExactlyOnceWith(owner.id, { key: 'other', text: 'Editing' })
  expect(fixtures.updateNickname).not.toHaveBeenCalled()
  expect(fixtures.updateBio).not.toHaveBeenCalled()
})

it('applies the uploaded avatar to the current profile', async () => {
  await harness.render(<Editor />)
  const file = new File(['avatar'], 'avatar.png', { type: 'image/png' })
  const picker = input('input[type="file"]')
  Object.defineProperty(picker, 'files', { value: [file], configurable: true })
  await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(fixtures.updateAvatar).toHaveBeenCalledExactlyOnceWith(owner.id, file)
  expect(fixtures.updateUser).toHaveBeenCalledExactlyOnceWith(owner.id, { avatarUrl: 'avatar.png' })
})

it('identifies sign-out rather than quitting the app while the request is pending', async () => {
  const pending = Promise.withResolvers<{ success: boolean }>()
  fixtures.logout.mockReturnValueOnce(pending.promise)
  await harness.render(<Editor />)
  const action = button('account.logout')
  await clickElement(action)
  expect.soft(action.textContent).toBe('正在退出登录…')
  await act(async () => pending.resolve({ success: true }))
})

it('signs out to switch where only one account can be signed in', async () => {
  await harness.render(<Editor />)
  await clickElement(button('account.switch'))
  expect(fixtures.logout).toHaveBeenCalledOnce()
})

it('lists the accounts signed in here to switch, and signs no one out', async () => {
  const row = (accountId: string, email: string) => ({ accountId, email, space: null, signedOut: false })
  const team = { ...row('account-team', 'seat@organization.invalid'), space: { kind: 'organization', name: 'Lab' } }
  Object.assign(platform, {
    listPageSignIns: async () => [row(owner.id, owner.email), row('account-other', 'other@example.test'), team],
    openPageSignIn: async () => null,
  })
  try {
    await harness.render(<Editor />)
    await clickElement(button('account.switch'))
    const rows = () => [...document.querySelectorAll('[data-testid="switch-account-row"]')]
    await vi.waitFor(() => expect(rows().map(node => node.getAttribute('data-account'))).toEqual(['account-other', owner.id, 'account-team', 'another']))
    // A personal row says which one by its email; an organization's row is its name alone.
    expect(rows()[0].textContent).toContain('other@example.test')
    expect(rows()[2].textContent).toContain('Lab')
    expect(rows()[2].textContent).not.toContain('@')
    expect(rows().filter(node => node.getAttribute('aria-current') === 'true').map(node => node.getAttribute('data-account'))).toEqual([owner.id])
    expect(fixtures.logout).not.toHaveBeenCalled()
  } finally { Object.assign(platform, { listPageSignIns: undefined, openPageSignIn: undefined }) }
})
