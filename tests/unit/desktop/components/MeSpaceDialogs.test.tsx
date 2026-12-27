// @vitest-environment jsdom
// A row whose account is disabled (@@@spaces): what marks it, and what a tap on it opens.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clickElement, createReactHarness } from '../../../support/testHarness'
import { i18n } from '@/i18n'
import { edition } from '@gugu/edition/renderer'
import { platform } from '@/platform'
import type { Space } from '@/features/accounts/spaces'

vi.mock('@/pages/LoginPage', () => ({ LoginPage: () => null }))

const { MeSpaceDialogs } = await import('@/components/me/MeSpaceDialogs')

const row: Space = { accountId: 'seat', kind: 'organization', name: 'Lab', email: 'seat@team.invalid', address: 'me@lab.test', signedOut: true }
const lost = vi.fn(async () => {}), forget = vi.fn(async () => {}), close = vi.fn()
let refused: (address: string) => void = () => {}
let harness: ReturnType<typeof createReactHarness>

beforeEach(async () => {
  vi.clearAllMocks()
  await i18n.changeLanguage('en-US')
  Object.assign(platform, { lostPageSignIn: lost, forgetPageSignIn: forget, listPageSignIns: async () => [] })
  edition.me.SpaceDialog = ({ onDisabled }) => { refused = onDisabled; return null }
  harness = createReactHarness()
})
afterEach(() => { harness.cleanup(); edition.me.SpaceDialog = null })

it('marks the row only when the address answered as disabled is its own', async () => {
  await harness.render(<MeSpaceDialogs dialog={{ kind: 'sign-in', space: row }} onClose={close} />)
  await act(async () => { refused('other@lab.test') })
  expect(lost).not.toHaveBeenCalled()
  await act(async () => { refused(' Me@Lab.test ') })
  expect(lost).toHaveBeenCalledExactlyOnceWith('seat', true)
})

it('opens why, not a sign-in, on a disabled row, and removes it from this device', async () => {
  await harness.render(<MeSpaceDialogs dialog={{ kind: 'sign-in', space: { ...row, disabled: true } }} onClose={close} />)
  expect(document.body.textContent).toContain('account disabled')
  expect(document.body.textContent).toContain('Lab')
  await clickElement(document.querySelector('[data-testid="me-space-remove"]')!)
  expect(forget).toHaveBeenCalledExactlyOnceWith('seat')
  expect(close).toHaveBeenCalled()
})
