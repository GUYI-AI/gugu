import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { TopicSummary } from '@gugu/core/shared/types/chat'
import type { MemberProfileCardModel } from '@/components/MemberProfileCard'
import type { ActiveMemberProfile } from '@/components/memberProfileModels'
import { Popover } from '@/components/ui/Popover'
import { MemberProfileRoot, MemberProfilePopover } from '@/components/MemberProfilePopover'
import { PhoneRoomComposerControls } from '@/mobile/chat/PhoneRoomComposerControls'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { chat, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

const topics: TopicSummary[] = Array.from({ length: 35 }, (_, n) => ({ chat_id: `topic-${n}`, name: n < 2 ? '同名话题' : `讨论 ${n}`,
  source_message_id: `source-${n}`, creator_user_id: 'owner', last_message_at: null, message_count: 0, participant_count: 1, is_participant: true }))
const agents: MemberProfileCardModel[] = ['agent-a', 'agent-b'].map(id => ({ id, displayName: '同名智能体', avatar: null, email: null,
  type: 'agent', ownerUserId: 'another-owner', role: 'member', membership: 'current', profileScope: 'group', agentStatus: 'offline' }))
// The shared menu shows its search from 11 rows on.
const many: MemberProfileCardModel[] = [...agents, ...Array.from({ length: 10 }, (_, n) => ({ ...agents[0]!, id: `other-${n}`, displayName: `其它智能体 ${n}` }))]
let harness: ReturnType<typeof createReactHarness> | null = null
const picked = vi.fn(), opened = vi.fn()
function Fixture({ members }: { members: MemberProfileCardModel[] }) {
  const [handle] = useState(() => Popover.createHandle<ActiveMemberProfile>())
  return <><PhoneRoomComposerControls chatId="source-room" topics={topics} topicsReady current={null} onPick={picked} members={members}
    roster={{ ready: true, failed: false, retry: () => {} }} userId="owner" profileOpener={{ handle }} onOpenAgent={opened} />
    <MemberProfileRoot handle={handle}>{profile => <MemberProfilePopover profile={profile} onClose={() => handle.close()} />}</MemberProfileRoot></>
}
async function mount(members: MemberProfileCardModel[] = agents) {
  await page.viewport(390, 844); setLocalePreference('zh-CN'); document.documentElement.setAttribute('data-phone-shell', '')
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' })
  await renderWithAppProviders(harness, <LocalizationProvider><Fixture members={members} /></LocalizationProvider>, {
    auth: { id: 'owner' }, chat: { chats: [chat({ id: 'source-room', kind: 'group' })] }, contacts: { contacts: [] },
  })
}
afterEach(() => { harness?.cleanup(); harness = null; picked.mockClear(); opened.mockClear(); document.documentElement.removeAttribute('data-phone-shell') })

const menu = () => document.querySelector<HTMLElement>('[data-testid="phone-room-controls-sheet"] .gg-phone-room-menu-list')!
const search = () => document.querySelector<HTMLInputElement>('[data-testid="phone-room-controls-sheet"] .gg-menu-search input')

it('keeps topic search first and in place while the rows scroll, preserving duplicate-name selection IDs', async () => {
  await mount(); await page.getByTestId('phone-room-topics').click()
  await until('the menu with its search', () => !!document.querySelector('[data-testid="phone-room-controls-sheet"] .gg-menu-search'))
  // The search stands over the list; only the rows scroll under it.
  const field = search()!.closest<HTMLElement>('.gg-menu-search')!
  expect(field.nextElementSibling).toBe(menu())
  await waitForEntranceSettled(document.querySelector('[data-testid="phone-room-controls-sheet"]')!)
  const stands = field.getBoundingClientRect().top
  menu().scrollTop = 400; await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  expect(menu().scrollTop).toBeGreaterThan(0)
  expect(field.getBoundingClientRect().top).toBe(stands)
  await page.elementLocator(search()!).fill('没有这个话题')
  await expect.element(page.getByText('无结果', { exact: true })).toBeVisible()
  await page.elementLocator(search()!).fill('同名')
  expect(document.querySelectorAll('[data-testid="group-menu-topic"]')).toHaveLength(2)
  await page.elementLocator(document.querySelector<HTMLElement>('[data-topic-id="topic-1"]')!).click()
  expect(picked).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ chat_id: 'topic-1' }))
})

it('searches the actual Agent roster and opens the chosen profile without creating a conversation', async () => {
  await mount(many); await page.getByTestId('phone-room-agents').click()
  await until('the menu with its search', () => !!document.querySelector('[data-testid="phone-room-controls-sheet"] .gg-menu-search'))
  await page.elementLocator(search()!).fill('同名')
  expect(document.querySelectorAll('[data-testid="phone-room-agent"]')).toHaveLength(2)
  await page.elementLocator(document.querySelector<HTMLElement>('[data-agent-id="agent-b"]')!).click()
  await until('profile B opened by ID', () => !!document.querySelector('[data-profile-member-id="agent-b"]'))
  expect(opened).not.toHaveBeenCalled()
})

it('shows no search box over a short list or in a room with no agents', async () => {
  await mount(); await page.getByTestId('phone-room-agents').click()
  await until('two agents', () => document.querySelectorAll('[data-testid="phone-room-agent"]').length === 2)
  expect(search()).toBeNull()
  harness?.cleanup(); harness = null
  await mount([]); await page.getByTestId('phone-room-agents').click()
  await expect.element(page.getByText('群里暂无智能体', { exact: true })).toBeVisible()
  expect(search()).toBeNull()
})
