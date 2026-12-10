import { agentFailureIsQuota, agentFailureReason } from '@gugu/core/shared/agentQuotaReason'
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

it.each([
  ['zh-CN', '额度用完', '额度重置时间', '限流'],
  ['en-US', '5-hour limit', 'Quota resets at', 'rate limited'],
] as const)('%s group messages distinguish the Claude quota window from a plain 429', async (locale, quota, reset, throttle) => {
  await page.viewport(740, 310)
  setLocalePreference(locale)
  await i18n.changeLanguage(locale)
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  harness.container.style.cssText = 'position:fixed;inset:0;padding:28px;background:var(--bg);color:var(--fg)'
  const agent = { id: 'agent', displayName: 'Claude Code', type: 'agent', avatar: null } as MemberProfileCardModel
  const resetsAt = Date.parse('2026-12-02T17:50:00.000Z') / 1000
  const failures = [
    `HTTP 429 rate_limit_error: You've hit your 5-hour limit\nerrorKind=rate_limit, apiError=usage_limit_reached, rateLimitType=five_hour, status=rejected, resetsAt=${resetsAt}`,
    'HTTP 429 Too Many Requests',
  ]
  const rows = failures.map((raw, index) => {
    const id = `notice-${index}`
    const reason = agentFailureReason(raw) ?? 'generic'
    return message({
      id, sender_user_id: agent.id, content_type: 'system', is_mine: false,
      client_message_id: turnFailureMarker(id, reason), reply_to_message_id: 'source',
      reply_to_content: locale === 'zh-CN' ? '帮我检查这条消息。' : 'Please check this message.',
      content: agentFailureIsQuota(reason)
        ? 'This model account has reached its usage limit.\nQuota resets at 2026-12-02T17:50:00.000Z'
        : 'Too many requests to this model. Please try again shortly.',
    })
  })
  await renderWithAppProviders(harness, <>{rows.map(msg => <MessageSenderProvider key={msg.id} message={msg} group>
    <MessageBubble msg={msg} isGroup memberProfile={agent} memberProfiles={{ [agent.id]: agent }}
      onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} />
  </MessageSenderProvider>)}</>)
  const bubbles = harness.container.querySelectorAll('[data-agent-reply-failure]')
  expect(bubbles).toHaveLength(2)
  if (import.meta.env.VITE_QUOTA_CAPTURE === '1') {
    await page.screenshot({ element: harness.container, path: `agent-quota-${locale}.png` })
  }
  expect(bubbles[0]?.textContent).toContain(quota)
  expect(bubbles[0]?.textContent).toContain(reset)
  expect(bubbles[1]?.textContent).toContain(throttle)
  expect(bubbles[1]?.textContent).not.toContain(reset)
})
