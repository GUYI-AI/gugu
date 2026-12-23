import { useState } from 'react'
import { afterEach, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { Popover } from '@/components/ui/Popover'
import { MemberProfileAvatarButton } from '@/components/MemberProfileAvatarButton'
import { MemberProfileRoot, MemberProfilePopover } from '@/components/MemberProfilePopover'
import type { ActiveMemberProfile } from '@/components/memberProfileModels'
import type { MemberProfileCardModel } from '@/components/MemberProfileCard'
import { contactWithProfile, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { answerRest } from '../../../../../../../tests/support/answerRest'
import '@/i18n/registerMessagingCatalog'
import '@/i18n/registerContactsCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

// A message's avatar opens its member's card. On the desktop the card sits beside the avatar, which is lit while it is
// open, to say whose card it is. On the phone the card is a bottom sheet over the page, tied to no avatar: the avatar
// stays as it was, so nothing of it shows at the sheet's edge.
const bot: MemberProfileCardModel = { id: 'bot-1', displayName: '预发机器人', avatar: null, email: null, type: 'agent', ownerUserId: 'owner', role: 'member', membership: 'current', profileScope: 'group', agentStatus: 'offline' }
answerRest({ 'rpc/get_agent_presence_batch': () => ({ results: {} }) })
let harness: ReturnType<typeof createReactHarness> | null = null
afterEach(() => { harness?.cleanup(); harness = null; document.documentElement.removeAttribute('data-phone-shell') })

function Content() {
  const [handle] = useState(() => Popover.createHandle<ActiveMemberProfile>())
  return <>
    <MemberProfileAvatarButton member={bot} testId={'message-avatar-profile-button' as never} messageSenderId={bot.id}
      profile={{ handle, payload: { member: bot } as ActiveMemberProfile }} />
    <MemberProfileRoot handle={handle}>{(profile) => <MemberProfilePopover profile={profile} onClose={() => handle.close()} />}</MemberProfileRoot>
  </>
}

async function openCard(width: number) {
  await page.viewport(width, 844)
  if (width < 720) document.documentElement.setAttribute('data-phone-shell', '')
  setLocalePreference('zh-CN')
  harness = createReactHarness()
  await renderWithAppProviders(harness, <LocalizationProvider><Content /></LocalizationProvider>, {
    auth: { id: 'owner' },
    contacts: { contacts: [contactWithProfile({ id: 'bot-1', type: 'agent', display_name: '预发机器人', owner_user_id: 'owner' })] },
  })
  const avatar = document.querySelector<HTMLElement>('[data-testid="message-avatar-profile-button"]')!
  const before = getComputedStyle(avatar)
  const closed = { border: before.borderTopColor, background: before.backgroundColor }
  await page.getByTestId('message-avatar-profile-button').click()
  await until('the profile card', () => document.querySelectorAll('[data-profile-member-id="bot-1"]').length > 1)
  const after = getComputedStyle(avatar)
  return { closed, open: { border: after.borderTopColor, background: after.backgroundColor } }
}

it('on the phone the avatar under the profile sheet stays as it was', async () => {
  const { closed, open } = await openCard(390)
  expect(document.querySelector('.gg-phone-profile-sheet'), 'the card is the phone sheet').not.toBeNull()
  expect(open).toEqual(closed)
})

it('on the desktop the avatar beside its open card is lit', async () => {
  const { closed, open } = await openCard(1280)
  expect(document.querySelector('.gg-phone-profile-sheet')).toBeNull()
  expect(open.border).not.toBe(closed.border)
  expect(open.background).not.toBe(closed.background)
})
