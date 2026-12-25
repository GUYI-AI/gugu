import { turnFailureMarker } from '@gugu/core/shared/ui/systemNotice'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { MessageSenderProvider } from '@/components/chat/MessageSenderProvider'
import type { MemberProfileCardModel } from '@/components/MemberProfileCard'
import { i18n, setLocalePreference } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

vi.mock('@gugu/core/cloud/config', async (original) => ({
  ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key',
}))
const { MessageBubble } = await import('@/components/chat/MessageBubble')
let harness: ReturnType<typeof createReactHarness>
afterEach(() => harness?.cleanup())

// The row as the host writes it (agentInboxReader `deliveryDisclosureMessage`): an unclassified failure's text is the
// agent's own error. Every failure is drawn one way, as the Agent's message; none as a card.
it.each(['zh-CN', 'en-US'] as const)('%s an unclassified failure is the agent\'s own message saying its error', async (locale) => {
  await page.viewport(740, 240)
  setLocalePreference(locale)
  await i18n.changeLanguage(locale)
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  harness.container.style.cssText = 'position:fixed;inset:0;padding:28px;background:var(--bg);color:var(--fg)'
  const agent = { id: 'agent', displayName: 'Research agent', type: 'agent', avatar: null } as MemberProfileCardModel
  const msg = message({
    id: 'failure', sender_user_id: agent.id, content_type: 'system', is_mine: false,
    client_message_id: turnFailureMarker('failure', 'generic'), content: 'Authentication required',
  })
  await renderWithAppProviders(harness, <MessageSenderProvider message={msg} group>
    <MessageBubble msg={msg} isGroup memberProfile={agent} memberProfiles={{ [agent.id]: agent }}
      onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} />
  </MessageSenderProvider>)
  const bubble = harness.container.querySelector('[data-agent-reply-failure]')
  expect(bubble?.querySelectorAll('[role="alert"]')).toHaveLength(1)
  expect(bubble?.querySelector('[data-failure-word]')?.textContent).toBe(locale === 'zh-CN' ? '失败' : 'Failed')
  expect(bubble?.querySelector('[data-failure-raw]')?.textContent).toBe(msg.content)
  expect(harness.container.textContent?.match(/Authentication required/g)).toHaveLength(1)
  expect(harness.container.textContent).toContain('Research agent')
  expect(harness.container.querySelector('[role="status"]')).toBeNull()
  expect(harness.container.textContent).not.toMatch(/回复未完成|Reply not completed/)
})
