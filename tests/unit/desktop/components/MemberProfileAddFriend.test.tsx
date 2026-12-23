// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MemberProfileCard, type MemberProfileCardModel } from '../../../../apps/desktop/src/components/MemberProfileCard'
import { clickElement, contact, createReactHarness, renderWithAppProviders, waitForCondition } from '../../../support/testHarness'

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => { harness.cleanup(); vi.restoreAllMocks() })

const person = (id: string, extra: Partial<MemberProfileCardModel> = {}) =>
  ({ id, displayName: id, avatar: null, email: null, type: 'human', role: 'member', profileScope: 'group', ...extra }) as MemberProfileCardModel
const add = () => harness.container.querySelector<HTMLButtonElement>('[data-testid="member-profile-add-friend-button"]')
const message = () => harness.container.querySelector('[data-testid="member-profile-send-message-button"]')

it('asks a group member who is not a friend, beside 发消息', async () => {
  const sendRequest = vi.fn(async () => {})
  await renderWithAppProviders(harness, <MemberProfileCard member={person('bob')} onOpenChat={vi.fn()} />, {
    contacts: { contacts: [], sentRequests: [], sendRequest },
  })
  await waitForCondition(() => add() !== null, 'no add-friend button')
  expect(message()?.parentElement).toBe(add()!.parentElement)
  await clickElement(add()!)
  expect(sendRequest).toHaveBeenCalledExactlyOnceWith('bob')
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
