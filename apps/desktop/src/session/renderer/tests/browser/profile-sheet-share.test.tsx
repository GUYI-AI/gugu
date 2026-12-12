import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { Popover } from '@/components/ui/Popover'
import { MemberProfileRoot, MemberProfilePopover } from '@/components/MemberProfilePopover'
import type { ActiveMemberProfile } from '@/components/memberProfileModels'
import type { MemberProfileCardModel } from '@/components/MemberProfileCard'
import { PhoneRoomComposerControls } from '@/mobile/chat/PhoneRoomComposerControls'
import { chat, contact, contactWithProfile, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { answerRest } from '../../../../../../../tests/support/answerRest'
import '@/i18n/registerMessagingCatalog'
import '@/i18n/registerContactsCatalog'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

// The phone's profile card is a bottom sheet outside its popover; a sheet the card opens (Share) is another sheet on top.
// A press in that sheet is not a press outside the card: the card, and the sheet it opened, stay.
const agent: MemberProfileCardModel = { id: 'my-agent', displayName: '设计助手', avatar: null, email: null, type: 'agent', ownerUserId: 'owner', role: 'member', membership: 'current', profileScope: 'group', agentStatus: 'offline' }
answerRest({ 'rpc/get_agent_presence_batch': () => ({ results: {} }) })
let harness: ReturnType<typeof createReactHarness> | null = null
afterEach(() => { harness?.cleanup(); harness = null; document.documentElement.removeAttribute('data-phone-shell') })

function Content() {
  const [handle] = useState(() => Popover.createHandle<ActiveMemberProfile>())
  return <>
    <PhoneRoomComposerControls chatId="room" topics={[]} topicsReady current={null} onPick={vi.fn()} members={[agent]}
      roster={{ ready: true, failed: false, retry: vi.fn() }} userId="owner" profileOpener={{ handle }} onOpenAgent={vi.fn()} />
    <MemberProfileRoot handle={handle}>{(profile) => <MemberProfilePopover profile={profile} onClose={() => handle.close()} />}</MemberProfileRoot>
  </>
}

it('ticking a friend in the Share sheet opened from the phone profile card keeps the card and the sheet open', async () => {
  await page.viewport(390, 844)
  document.documentElement.setAttribute('data-phone-shell', '')
  setLocalePreference('zh-CN')
  harness = createReactHarness()
  const friends = [contact({ id: 'alice', display_name: '林知夏' }), contact({ id: 'bob', display_name: '陈小川' })]
  await renderWithAppProviders(harness, <LocalizationProvider><Content /></LocalizationProvider>, {
    auth: { id: 'owner' },
    chat: { chats: [chat({ id: 'room', kind: 'group' })] },
    contacts: { contacts: [contactWithProfile({ id: 'my-agent', type: 'agent', display_name: '设计助手', owner_user_id: 'owner' }), ...friends] },
  })
  await page.getByTestId('phone-room-agents').click()
  await page.getByTestId('phone-room-agent').click()
  await until('the profile card', () => !!document.querySelector('[data-profile-member-id="my-agent"]'))
  await page.getByRole('button', { name: '分享', exact: true }).click()
  const friend = page.getByText('林知夏', { exact: true })
  await expect.element(friend).toBeVisible()
  await friend.click()
  await expect.poll(() => document.querySelector('[data-profile-member-id="my-agent"]') !== null, { timeout: 1000 }).toBe(true)
  await expect.element(page.getByRole('listbox').getByText('林知夏', { exact: true })).toBeVisible()
  const row = document.querySelector('[data-share-contact="alice"], [data-pick-row="alice"]')!
  expect(row.getAttribute('aria-pressed') ?? row.getAttribute('aria-selected')).toBe('true')
})
