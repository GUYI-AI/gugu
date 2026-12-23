/**
 * Phone sheet edges, in a phone viewport with real CSS:
 *   · a full-screen sheet is laid over the shell, outside its status-bar padding: it keeps the status bar clear itself;
 *   · a profile sheet holds its card off the screen edge, whether the profile is a group member's or a direct one.
 */
import { createRoot, type Root } from 'react-dom/client'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cdp, page } from 'vitest/browser'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { Sheet } from '@/components/ui/Sheet'
import { MemberProfilePopover } from '@/components/MemberProfilePopover'
import type { MemberProfileCardModel } from '@/components/MemberProfileCard'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@/mobile/phone-look.css'
import '@/components/chat/phone-details.css'

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }))
vi.mock('@/store/chatContext', async (original) => ({
  ...(await original<object>()),
  useChatStore: () => ({ chats: [], identitiesById: {}, profilesById: {}, getImRepository: () => new Promise(() => {}), activeChatId: null, drafts: {}, draftAttachments: {}, setDraft: () => {}, keepDraft: () => {}, setDraftAttachments: () => {} }),
}))
vi.mock('@/store/auth', async (original) => ({ ...(await original<object>()), useAuth: () => ({ user: { id: 'owner', bio: null, email: null } }) }))
vi.mock('@/store/contactsContext', async (original) => ({ ...(await original<object>()), useContactsStore: () => ({ contacts: [], sentRequests: [], updateContactAlias: async () => {} }) }))
vi.mock('@/hooks/useAgentDisplayStatus', async (original) => ({ ...(await original<object>()), useAgentDisplayStatus: () => ({ presence: { presentation: null } }) }))

const STATUS_BAR = 52
let root: Root | null = null
beforeEach(() => page.viewport(412, 842))
afterEach(async () => {
  root?.unmount()
  root = null
  document.body.replaceChildren()
  await cdp().send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 0, left: 0, right: 0 } })
})
const mount = (node: ReactNode) => {
  root = createRoot(document.body.appendChild(document.createElement('div')))
  root.render(node)
}
const sheet = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)

it('a full-screen sheet starts its content below the status bar', async () => {
  await cdp().send('Emulation.setSafeAreaInsetsOverride', { insets: { top: STATUS_BAR, bottom: 0, left: 0, right: 0 } })
  mount(<Sheet onClose={() => {}} fullScreenMobile testId="full-sheet"><button>First control</button></Sheet>)
  await until('the sheet is open', () => sheet('full-sheet') != null)
  const box = sheet('full-sheet')!
  await until('the sheet entrance finishes', () => box.getAnimations().every((animation) => animation.playState === 'finished'))
  expect(box.getBoundingClientRect().top, 'the page itself covers the whole screen').toBe(0)
  expect(box.querySelector('button')!.getBoundingClientRect().top).toBeGreaterThanOrEqual(STATUS_BAR)
})

it('a bottom sheet keeps no status-bar padding: it never reaches the top', async () => {
  await cdp().send('Emulation.setSafeAreaInsetsOverride', { insets: { top: STATUS_BAR, bottom: 0, left: 0, right: 0 } })
  mount(<Sheet onClose={() => {}} mobileFitContent testId="bottom-sheet"><button>First control</button></Sheet>)
  await until('the sheet is open', () => sheet('bottom-sheet') != null)
  expect(getComputedStyle(sheet('bottom-sheet')!).paddingTop).toBe('0px')
})

for (const profileScope of ['direct', 'group'] as const) {
  it(`a ${profileScope} profile sheet holds the card off the screen edge`, async () => {
    const member = { id: 'member-b', guguNumber: 110356, displayName: 'B', avatar: null, bio: 'Plays the cello', email: null, type: 'human', role: 'member', profileScope } as MemberProfileCardModel
    mount(<MemberProfilePopover profile={{ member }} onClose={() => {}} />)
    await until('the card is in the sheet', () => sheet('group-member-profile-menu')?.querySelector('[data-phone-member-card]') != null)
    const card = sheet('group-member-profile-menu')!.querySelector<HTMLElement>('[data-phone-member-card]')!
    const { left, right } = card.getBoundingClientRect()
    // The group sheet adds its own inset on top of the shared 20px.
    expect(left).toBeGreaterThanOrEqual(20)
    expect(right).toBeLessThanOrEqual(412 - 20)
  })
}
