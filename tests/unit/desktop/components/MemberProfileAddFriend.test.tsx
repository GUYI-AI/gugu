// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HumanDmFriendshipNotice } from '../../../../apps/desktop/src/components/chat/HumanDmFriendshipNotice'
import { MemberProfileCard, type MemberProfileCardModel } from '../../../../apps/desktop/src/components/MemberProfileCard'
import { clickElement, contact, createReactHarness, renderWithAppProviders, waitForCondition } from '../../../support/testHarness'

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => { harness.cleanup(); vi.restoreAllMocks() })

const person = (id: string, extra: Partial<MemberProfileCardModel> = {}) =>
  ({ id, displayName: id, avatar: null, email: null, type: 'human', role: 'member', profileScope: 'group', ...extra }) as MemberProfileCardModel
const add = () => harness.container.querySelector<HTMLButtonElement>('[data-testid="member-profile-add-friend-button"]')
const message = () => harness.container.querySelector('[data-testid="member-profile-send-message-button"]')
const note = () => harness.container.querySelector<HTMLTextAreaElement>('[data-testid="friend-request-note"] textarea')
const send = () => harness.container.querySelector<HTMLButtonElement>('[data-testid="friend-request-send"]')!
const write = (text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set?.call(note(), text)
  note()!.dispatchEvent(new Event('input', { bubbles: true }))
})

it('asks a group member who is not a friend, beside 发消息, with a note sent only on 发送', async () => {
  const sendRequest = vi.fn(async () => {})
  await renderWithAppProviders(harness, <MemberProfileCard member={person('bob')} onOpenChat={vi.fn()} />, {
    contacts: { contacts: [], sentRequests: [], sendRequest },
  })
  await waitForCondition(() => add() !== null, 'no add-friend button')
  expect(message()?.parentElement).toBe(add()!.parentElement)
  await clickElement(add()!)
  expect(sendRequest).not.toHaveBeenCalled()
  expect(add()).toBeNull()
  await write('我是群里的同事')
  await clickElement(send())
  expect(sendRequest).toHaveBeenCalledExactlyOnceWith('bob', '我是群里的同事')
  await waitForCondition(() => note() === null, 'the note stayed after sending')
})

it('sends nothing when the note is cancelled', async () => {
  const sendRequest = vi.fn(async () => {})
  await renderWithAppProviders(harness, <MemberProfileCard member={person('bob')} />, {
    contacts: { contacts: [], sentRequests: [], sendRequest },
  })
  await waitForCondition(() => add() !== null, 'no add-friend button')
  await clickElement(add()!)
  const cancel = [...harness.container.querySelectorAll<HTMLButtonElement>('[data-testid="friend-request-note"] button')].find(button => button !== send())!
  await clickElement(cancel)
  expect(note()).toBeNull()
  expect(add()).not.toBeNull()
  expect(sendRequest).not.toHaveBeenCalled()
})

it('asks from the DM footer the same way, and keeps the note when the send fails', async () => {
  const sendRequest = vi.fn(async () => { throw new Error('network down') })
  await renderWithAppProviders(harness, <HumanDmFriendshipNotice chatId="dm-1" kind="dm" currentUserId="user-1" peer={{ id: 'bob', type: 'human' } as never} />, {
    contacts: { contacts: [], sentRequests: [], sendRequest },
  })
  const notice = () => harness.container.querySelector('[data-testid="human-dm-friendship-notice"]')
  await waitForCondition(() => notice() !== null, 'no notice')
  await clickElement(notice()!.querySelector('button')!)
  expect(sendRequest).not.toHaveBeenCalled()
  await write('hello')
  await clickElement(send())
  await waitForCondition(() => harness.container.querySelector('[data-testid="friend-request-failed"]') !== null, 'failure not said')
  expect(note()!.value).toBe('hello')
  expect(send().disabled).toBe(false)
})

it('hands the 咕咕号 to 发消息, so a refused direct message can offer 添加好友', async () => {
  const onOpenChat = vi.fn()
  await renderWithAppProviders(harness, <MemberProfileCard member={person('bob', { guguNumber: 100200 })} onOpenChat={onOpenChat} />, {
    contacts: { contacts: [], sentRequests: [] },
  })
  await clickElement(message() as HTMLElement)
  expect(onOpenChat).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'bob', guguNumber: 100200 }))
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
