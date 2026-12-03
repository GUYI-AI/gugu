// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GroupJoinConfirmDialog } from '@/components/contacts/GroupInvite'
import { i18n } from '@/i18n/runtime'
import '@/i18n/registerMainCatalog'
import { AUTOMATION_TEST_IDS } from '@/lib/automationDom'
import { clickElement, createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

let harness: ReturnType<typeof createReactHarness>

beforeEach(async () => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
  }))
  harness = createReactHarness()
  await i18n.changeLanguage('en-US')
})

afterEach(() => {
  harness.cleanup()
  vi.unstubAllGlobals()
})

it('explains admin approval and submits the request only once', async () => {
  const confirm = vi.fn()
  const cancel = vi.fn()
  await renderWithAppProviders(harness, <GroupJoinConfirmDialog
    group={{ name: 'Research Group', public_id: 427, member_count: 3, join_mode: 'approval' }}
    onConfirm={confirm} onCancel={cancel}
  />)
  const submit = document.querySelector<HTMLButtonElement>(`[data-testid="${AUTOMATION_TEST_IDS.groupJoinConfirmButton}"]`)!
  expect(submit.textContent).toContain('Request to join')
  expect(submit.closest('[role="dialog"]')?.textContent).toContain('This group requires admin approval.')
  await clickElement(submit)
  expect(submit.disabled).toBe(true)
  await clickElement(submit)
  expect(confirm).toHaveBeenCalledOnce()
  expect(cancel).not.toHaveBeenCalled()
})

it('allows cancelling a direct join before it sends a request', async () => {
  const confirm = vi.fn()
  const cancel = vi.fn()
  await renderWithAppProviders(harness, <GroupJoinConfirmDialog
    group={{ name: 'Research Group', public_id: 427, member_count: 3, join_mode: 'open' }}
    onConfirm={confirm} onCancel={cancel}
  />)
  const dialog = document.querySelector('[role="dialog"]')!
  const submit = dialog.querySelector(`[data-testid="${AUTOMATION_TEST_IDS.groupJoinConfirmButton}"]`)!
  expect(submit.textContent).toBe('Join')
  expect(dialog.textContent).not.toContain('This group requires admin approval.')
  const cancelButton = [...dialog.querySelectorAll('button')].find((button) => button.textContent === 'Cancel')!
  await clickElement(cancelButton)
  expect(cancel).toHaveBeenCalledOnce()
  expect(confirm).not.toHaveBeenCalled()
})
