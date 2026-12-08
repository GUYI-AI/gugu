// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import type { ContactsLoadStatus } from '@/store/contactsContext'
import { clickElement, createReactHarness, typeInto } from '../../../support/testHarness'

const readings = vi.hoisted(() => ({
  contacts: [] as ContactUser[],
  status: 'ready' as ContactsLoadStatus,
  refresh: vi.fn(async () => undefined),
}))
vi.mock('@/store/contactsContext', async (original) => ({
  ...await original<typeof import('@/store/contactsContext')>(),
  useContactsStore: () => ({
    contacts: readings.contacts, contactsStatus: readings.status, loadingContacts: readings.status === 'loading',
    refreshContacts: readings.refresh,
  }),
}))
vi.mock('@/hooks/useMobileShell', () => ({ useMobileShell: () => false }))
vi.mock('@/session/renderer/lib/remote-sessions/session-directory', async (original) => ({
  ...await original<typeof import('@/session/renderer/lib/remote-sessions/session-directory')>(),
  usePhoneSessionDirectory: vi.fn(),
  useLiveDeviceSessions: () => ({}),
}))

const { MemberPicker } = await import('@/components/member-picker/MemberPicker')
const contact = (id: string, display_name: string): ContactUser => ({
  id, display_name, avatar: null, bio: null, type: 'human',
})
const alpha = contact('alpha', 'Alpha')
const beta = contact('beta', 'Beta')
const locked = contact('locked', 'Locked')
const common = { title: 'Members', confirmLabel: (count: number) => `Confirm ${count}`, onClose: vi.fn() }
type PickerProps = ComponentProps<typeof MemberPicker>
type PickerOptions<T = PickerProps> = T extends PickerProps ? Omit<T, keyof typeof common> : never

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  readings.contacts = [alpha, beta, locked]
  readings.status = 'ready'
  vi.clearAllMocks()
  harness = createReactHarness()
})
afterEach(() => harness.cleanup())

const renderPicker = (props: PickerOptions) => harness.render(<MemberPicker {...common} {...props} />)
function field(): HTMLInputElement {
  const entry = harness.container.querySelector<HTMLInputElement>('input[role="combobox"]')
  if (!entry) throw new Error('Missing search field')
  return entry
}
function confirmation(): HTMLButtonElement {
  const button = [...harness.container.querySelectorAll('button')].find(el => el.textContent?.startsWith('Confirm '))
  if (!button) throw new Error('Missing confirmation')
  return button
}
async function option(id: string): Promise<HTMLElement> {
  return vi.waitFor(() => {
    const row = harness.container.querySelector<HTMLElement>(`[data-contact-option="${id}"]`)
    if (!row) throw new Error(`Missing contact option ${id}`)
    return row
  })
}
const key = (input: HTMLInputElement, pressed: string, more: KeyboardEventInit = {}) => act(async () => {
  input.dispatchEvent(new KeyboardEvent('keydown', { key: pressed, bubbles: true, cancelable: true, ...more }))
})

it('keeps existing members checked without allowing them into a group submission', async () => {
  const onConfirm = vi.fn(async () => ['beta'])
  await renderPicker({ onConfirm, lockedIds: new Set([locked.id]), initialSelectedIds: [locked.id, alpha.id] })
  expect(readings.refresh).toHaveBeenCalledOnce()
  const existing = await option(locked.id)
  expect(existing.getAttribute('aria-selected')).toBe('true')
  expect(existing.getAttribute('aria-disabled')).toBe('true')
  await clickElement(existing)
  expect(confirmation().textContent).toBe('Confirm 1')
  const search = field()
  await typeInto(search, 'Beta')
  await option(beta.id)
  await vi.waitFor(() => expect(search.getAttribute('aria-activedescendant')).toBe('member-option-beta'))
  await key(search, 'Enter', { isComposing: true })
  expect(confirmation().textContent).toBe('Confirm 1')
  await key(search, 'Enter')
  expect(search.value).toBe('')
  expect(confirmation().textContent).toBe('Confirm 2')
  await key(search, 'Enter', { ctrlKey: true })
  expect(onConfirm).toHaveBeenCalledExactlyOnceWith([alpha.id, beta.id])
  expect(confirmation().textContent).toBe('Confirm 1')
  expect((await option(beta.id)).getAttribute('aria-selected')).toBe('true')
})

it('replaces the prior row in single-pick mode and returns the contact', async () => {
  const onPick = vi.fn()
  await renderPicker({ onPick, initialSelectedIds: [alpha.id] })
  await clickElement(await option(beta.id))
  expect((await option(alpha.id)).getAttribute('aria-selected')).toBe('false')
  expect((await option(beta.id)).getAttribute('aria-selected')).toBe('true')
  await clickElement(confirmation())
  expect(onPick).toHaveBeenCalledExactlyOnceWith(beta)
})

it('blocks confirmation when a preselected contact is unavailable', async () => {
  const onConfirm = vi.fn()
  await renderPicker({ onConfirm, initialSelectedIds: ['missing'] })
  expect(harness.container.querySelector('[role="alert"]')).not.toBeNull()
  expect(confirmation().disabled).toBe(true)
  await key(field(), 'Enter', { metaKey: true })
  expect(onConfirm).not.toHaveBeenCalled()
})

it('shows the custom empty body only after the contact reading is ready', async () => {
  readings.contacts = []
  readings.status = 'loading'
  const props = { onConfirm: vi.fn(), empty: <span data-testid="empty-picker">No candidates</span> }
  await renderPicker(props)
  expect(harness.container.querySelector('[data-testid="empty-picker"]')).toBeNull()
  expect(confirmation().disabled).toBe(true)
  readings.status = 'ready'
  await renderPicker(props)
  expect(harness.container.querySelector('[data-testid="empty-picker"]')).not.toBeNull()
  expect(harness.container.querySelector('input[role="combobox"]')).toBeNull()
})

it('confirms only with someone picked; back hands over the picks', async () => {
  const onConfirm = vi.fn(), onBack = vi.fn()
  await renderPicker({ onConfirm, onBack, besideConfirm: <button type="button">Skip</button> })
  expect(confirmation().disabled).toBe(true)
  expect(confirmation().previousElementSibling?.textContent).toBe('Skip')
  await clickElement(await option('beta'))
  expect(confirmation().disabled).toBe(false)
  await clickElement(harness.container.querySelector<HTMLElement>('[data-testid="member-picker-back"]')!)
  expect(onBack).toHaveBeenCalledExactlyOnceWith(['beta'])
  expect(onConfirm).not.toHaveBeenCalled()
})

it('names each picked chip for removal, and a tap on it unpicks', async () => {
  await renderPicker({ onConfirm: vi.fn() })
  await clickElement(await option('beta'))
  const chip = harness.container.querySelector<HTMLButtonElement>('button[aria-label*="Beta"]')
  expect(chip?.getAttribute('aria-label')).not.toBe('Beta')
  await clickElement(chip!)
  expect(harness.container.querySelector('button[aria-label*="Beta"]')).toBeNull()
  expect(confirmation().disabled).toBe(true)
})
