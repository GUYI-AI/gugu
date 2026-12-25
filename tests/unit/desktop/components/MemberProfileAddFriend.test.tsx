// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FriendRequestHost } from '../../../../apps/desktop/src/components/contacts/FriendRequestHost'
import { openFriendRequest } from '../../../../apps/desktop/src/lib/uiEvents'
import { edition } from '@gugu/edition/renderer'
import type { DirectoryMembers } from '@gugu/edition-api/contract/renderer'
import { MemberProfileCard, type MemberProfileCardModel } from '../../../../apps/desktop/src/components/MemberProfileCard'
import { clickElement, contact, createReactHarness, renderWithAppProviders, waitForCondition } from '../../../support/testHarness'

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => { harness.cleanup(); vi.restoreAllMocks() })

const person = (id: string, extra: Partial<MemberProfileCardModel> = {}) =>
  ({ id, displayName: id, avatar: null, email: null, type: 'human', role: 'member', profileScope: 'group', ...extra }) as MemberProfileCardModel
const add = () => harness.container.querySelector<HTMLButtonElement>('[data-testid="member-profile-add-friend-button"]')
const message = () => harness.container.querySelector('[data-testid="member-profile-send-message-button"]')
// The note is written in a sheet of its own, outside the card.
const sheet = () => document.querySelector<HTMLElement>('[data-testid="friend-request-sheet"]')
const note = () => sheet()!.querySelector('textarea')!
const send = () => sheet()!.querySelector<HTMLButtonElement>('[data-testid="friend-request-send"]')!
const cancel = () => [...sheet()!.querySelectorAll('button')].find(button => button !== send())!
const write = (text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set?.call(note(), text)
  note().dispatchEvent(new Event('input', { bubbles: true }))
})
const escape = () => act(async () => { note().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
const openSheet = async (sendRequest: (...asked: unknown[]) => Promise<void>) => {
  await renderWithAppProviders(harness, <MemberProfileCard member={person('bob')} />, {
    contacts: { contacts: [], sentRequests: [], sendRequest },
  })
  await waitForCondition(() => add() !== null, 'no add-friend button')
  await clickElement(add()!)
}

it('asks a group member who is not a friend, beside 发消息, with a note sent only from the sheet', async () => {
  const sendRequest = vi.fn(async () => {})
  await renderWithAppProviders(harness, <MemberProfileCard member={person('bob')} onOpenChat={vi.fn()} />, {
    contacts: { contacts: [], sentRequests: [], sendRequest },
  })
  await waitForCondition(() => add() !== null, 'no add-friend button')
  expect(message()?.parentElement).toBe(add()!.parentElement)
  await clickElement(add()!)
  expect(sendRequest).not.toHaveBeenCalled()
  await write('我是群里的同事')
  await clickElement(send())
  expect(sendRequest).toHaveBeenCalledExactlyOnceWith('bob', '我是群里的同事')
  await waitForCondition(() => sheet() === null, 'the sheet stayed after sending')
})

// Someone in the account's organization directory needs no request; anyone else is offered one like everybody.
it.each([
  ['offers nothing for someone in the directory', { people: [{ id: 'bob' }], section: { title: 'Org', count: 1 } }, false],
  ['offers nothing while the directory is unread', { people: [], section: { title: 'Org', count: undefined } }, false],
  ['offers a request to someone outside the directory', { people: [{ id: 'carol' }], section: { title: 'Org', count: 1 } }, true],
])('%s', async (_name, directory, offered) => {
  vi.spyOn(edition.directory, 'useMembers').mockReturnValue({ ...directory, notice: null } as unknown as DirectoryMembers)
  await renderWithAppProviders(harness, <MemberProfileCard member={person('bob')} onOpenChat={vi.fn()} />, {
    contacts: { contacts: [], sentRequests: [], sendRequest: vi.fn() },
  })
  await waitForCondition(() => message() !== null, 'no card')
  if (offered) return waitForCondition(() => add() !== null, 'no add-friend button')
  // The friends read answers within this wait, as the offered case shows.
  await act(() => new Promise(resolve => setTimeout(resolve, 100)))
  expect(add()).toBeNull()
})

it('keeps the sheet and the note when the send fails', async () => {
  const sendRequest = vi.fn(async () => { throw new Error('network down') })
  await openSheet(sendRequest)
  await write('hello')
  await clickElement(send())
  await waitForCondition(() => sheet()!.querySelector('[data-testid="friend-request-failed"]')!.textContent !== '', 'failure not said')
  expect(note().value).toBe('hello')
  expect(send().disabled).toBe(false)
})

it('keeps the note when a request started waiting while it was written, and says so', async () => {
  const sendRequest = vi.fn(async () => { throw new Error('already waiting') })
  await openSheet(sendRequest)
  await write('hello')
  // Sent from another device in the meantime: the card now knows a request is waiting.
  await renderWithAppProviders(harness, <MemberProfileCard member={person('bob')} />, {
    contacts: { contacts: [], sentRequests: [{ receiver_id: 'bob', status: 'pending' }] as never, sendRequest },
  })
  await clickElement(send())
  await waitForCondition(() => sheet()?.querySelector('[data-testid="friend-request-failed"]')?.textContent?.includes('already waiting') ?? false, 'failure not said')
  expect(sendRequest).toHaveBeenCalledExactlyOnceWith('bob', 'hello')
  expect(note().value).toBe('hello')
})

it('sends nothing when the sheet is cancelled', async () => {
  const sendRequest = vi.fn(async () => {})
  await openSheet(sendRequest)
  await write('hello')
  await clickElement(cancel())
  await waitForCondition(() => sheet() === null, 'the sheet stayed')
  expect(add()).not.toBeNull()
  expect(sendRequest).not.toHaveBeenCalled()
})

it('ignores Escape while sending, and keeps the focus on the send button', async () => {
  let answer = () => {}
  await openSheet(() => new Promise<void>(resolve => { answer = resolve }))
  await clickElement(send())
  // A natively disabled button drops the focus to the page, where Escape closes the card behind.
  expect(send().hasAttribute('disabled')).toBe(false)
  expect(send().getAttribute('aria-disabled')).toBe('true')
  await escape()
  expect(sheet()).not.toBeNull()
  await act(async () => answer())
  await waitForCondition(() => sheet() === null, 'the sheet stayed after sending')
})

it.each([
  ['opens the same sheet', [], true],
  ['does not ask again while a request is waiting', [{ receiver_id: 'bob', status: 'pending' }], false],
] as const)('from a notice action: %s', async (_label, sentRequests, asks) => {
  const sendRequest = vi.fn(async () => {})
  await renderWithAppProviders(harness, <FriendRequestHost />, {
    contacts: { contacts: [], sentRequests: [...sentRequests] as never, sendRequest },
  })
  await act(async () => openFriendRequest({ id: 'bob', name: 'Bob', currentUserId: 'user-1' }))
  expect(sheet() !== null).toBe(asks)
  if (asks) {
    expect(sheet()!.textContent).toContain('Bob')
    await clickElement(send())
    expect(sendRequest).toHaveBeenCalledExactlyOnceWith('bob', '')
  } else expect(sendRequest).not.toHaveBeenCalled()
})

it('shows a request that is still waiting as sent', async () => {
  const sendRequest = vi.fn(async () => {})
  await renderWithAppProviders(harness, <MemberProfileCard member={person('bob')} />, {
    contacts: { contacts: [], sentRequests: [{ receiver_id: 'bob', status: 'pending' }] as never, sendRequest },
  })
  await waitForCondition(() => add() !== null, 'no add-friend button')
  expect(add()!.disabled).toBe(true)
})

it.each([
  ['a friend', person('bob'), [contact({ id: 'bob', display_name: 'Bob' })]],
  ['myself', person('user-1'), []],
  ['a group bot', person('bob'), []],
  ['an agent', person('bob', { type: 'agent', ownerUserId: 'other' }), []],
  ['someone who left', person('bob', { removedAt: '2026-12-01T00:00:00Z' }), []],
] as const)('offers nothing for %s', async (label, member, contacts) => {
  await renderWithAppProviders(harness, <MemberProfileCard member={member} bot={label === 'a group bot' ? {} as never : null} />, {
    contacts: { contacts: [...contacts], sentRequests: [] },
  })
  await waitForCondition(() => harness.container.textContent !== '', 'nothing drawn')
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(add()).toBeNull()
})
