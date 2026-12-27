import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import type { MemberProfileCardModel } from '@/components/MemberProfileCard'
import { serializeComposerCard } from '@gugu/core/shared/ui/agentCardModels'
import { MessageSenderProvider } from '@/components/chat/MessageSenderProvider'
import { i18n } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }))
vi.mock('@/hooks/useAgentHarnessIdentity', () => ({ useAgentHarnessIdentity: () => 'codex' }))
const { MessageBubble } = await import('@/components/chat/MessageBubble')
let harness: ReturnType<typeof createReactHarness>
afterEach(() => harness?.cleanup())
const sender = { id: 'peer', displayName: 'Peer', avatar: null, type: 'human' } as MemberProfileCardModel
const cases = [
  { label: 'direct reply', group: false, mine: false, grouped: false, row: '[data-message-time]' },
  { label: 'group sender', group: true, mine: false, grouped: false, row: '[data-message-sender-name]' },
  { label: 'own reply', group: true, mine: true, grouped: false, row: '[data-message-time]' },
  { label: 'same speaker reply', group: true, mine: false, grouped: true, row: '[data-message-time]' },
  { label: 'unavailable sender name', group: true, mine: false, grouped: false, row: '[data-message-time]', name: '' },
]

for (const mobile of [false, true]) for (const scenario of cases) {
  it(`${mobile ? 'phone' : 'desktop'} ${scenario.label}: the quote is one line at the top of the bubble, inside it, and only adds that line`, async () => {
    await page.viewport(mobile ? 390 : 1100, 800)
    harness = createReactHarness()
    harness.container.className = 'gugu-skin emlight'
    harness.container.style.cssText = `position:fixed;left:10px;top:100px;width:${mobile ? 370 : 900}px`
    const bubble = (quoted: boolean) => <MessageBubble
      msg={message({ id: quoted ? 'reply' : 'control', content: 'ok', is_mine: scenario.mine, sender_user_id: 'peer', created_at: '2026-10-30T07:59:00.000Z', reply_to_message_id: quoted ? 'source' : null, reply_to_sender_user_id: 'peer', reply_to_content: 'Original message' })}
      isGroup={scenario.group} compactMobile={mobile} groupedWithPrev={scenario.grouped}
      memberProfile={{ ...sender, displayName: scenario.name ?? sender.displayName }} memberProfiles={{ peer: sender }}
      onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} onShowMessage={() => {}} />
    await renderWithAppProviders(harness, <>{bubble(false)}{bubble(true)}</>)
    const [control, reply] = harness.container.querySelectorAll<HTMLElement>('[data-message-bubble-column]')
    const quote = reply.querySelector<HTMLElement>('[data-testid="message-reply-quote"]')!
    const box = reply.querySelector<HTMLElement>('[data-testid="message-bubble-action-target"]')!
    const style = getComputedStyle(box), a = quote.getBoundingClientRect(), b = box.getBoundingClientRect()
    expect(a.left, 'the quote stays inside the bubble').toBeGreaterThanOrEqual(b.left + parseFloat(style.paddingLeft) - 0.5)
    expect(a.right).toBeLessThanOrEqual(b.right - parseFloat(style.paddingRight) + 0.5)
    const name = reply.querySelector<HTMLElement>('[data-message-sender-name]')
    // The approved bubble design stands the quote 4 off what is above it and 4 off the words. A sender's name brings
    // some of the 4 above as its own bottom margin (the two collapse), so it adds less to the bubble there.
    const above = name?.getBoundingClientRect().bottom ?? b.top + parseFloat(style.paddingTop)
    expect(a.top - above, 'one step under the sender\'s name when there is one, else first in the bubble').toBeCloseTo(4, 0)
    const line = 4 - (name ? parseFloat(getComputedStyle(name).marginBottom) : 0) + a.height + 4
    expect(reply.getBoundingClientRect().height - control.getBoundingClientRect().height, 'the quote adds its own line and nothing else').toBeCloseTo(line + (parseFloat(style.rowGap) || 0), 0)
    const words = reply.querySelector<HTMLElement>('.gg-md')!
    expect(words.getBoundingClientRect().top - a.bottom, 'the words start one step under the quote').toBeCloseTo(4 + (parseFloat(style.rowGap) || 0), 0)
    expect(reply.querySelector('[data-message-time] button'), 'the time row holds no reply mark').toBeNull()
  })
}

it.each([false, true])('a card reply carries the quote above the card, outside the card\'s own button (mobile=%s)', async (mobile) => {
  await page.viewport(mobile ? 390 : 1100, 800)
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  harness.container.style.width = mobile ? '370px' : '900px'
  const content = serializeComposerCard({ v: 1, type: 'task', text: 'Task', agentUserId: 'peer', agentName: 'Peer', agentType: 'codex', sessionId: 'session', projectId: 'project', deviceId: 'device', machineLabel: 'This computer' })
  const card = (reply: boolean) => <MessageBubble msg={message({ id: reply ? 'card-reply' : 'card', content_type: 'card', content, is_mine: true, reply_to_message_id: reply ? 'source' : null, reply_to_sender_user_id: 'peer', reply_to_content: 'Original' })}
    memberProfiles={{ peer: sender }} compactMobile={mobile} isGroup onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} onShowMessage={() => {}} />
  await renderWithAppProviders(harness, <>{card(false)}{card(true)}</>)
  const [control, reply] = harness.container.querySelectorAll<HTMLElement>('[data-testid="message-bubble-action-target"]')
  const quote = reply.querySelector<HTMLElement>('[data-testid="message-reply-quote"]')!
  const face = reply.querySelector<HTMLElement>('[data-testid="composer-card"]')!
  expect(quote.closest('[data-testid="composer-card"]'), 'the quote is not inside the card').toBeNull()
  expect(quote.getBoundingClientRect().bottom).toBeLessThanOrEqual(face.getBoundingClientRect().top + 0.5)
  expect(face.getBoundingClientRect().height, 'the card itself keeps its height').toBe(control.querySelector<HTMLElement>('[data-testid="composer-card"]')!.getBoundingClientRect().height)
})

it.each([{ mobile: true, width: 370 }, { mobile: false, width: 240 }, { mobile: false, width: 320 }])('keeps the start of a clickable long name visible with end ellipsis on a reply ($mobile/$width)', async ({ mobile, width }) => {
  await page.viewport(mobile ? 390 : 1100, 800)
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  harness.container.style.cssText = `position:fixed;left:10px;top:100px;width:${width}px`
  const name = 'lane-chatquote1062-peer-c38f-1030-longer-than-any-row'
  const msg = message({ id: 'long-name-reply', chat_id: 'group', sender_user_id: 'peer', content: 'ok', is_mine: false, reply_to_message_id: 'source', reply_to_sender_user_id: 'peer', reply_to_content: 'Original' })
  await renderWithAppProviders(harness, <MessageSenderProvider message={msg} group>
    <MessageBubble msg={msg} isGroup compactMobile={mobile} memberProfile={{ ...sender, displayName: name }} memberProfiles={{ peer: sender }}
      onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} onShowMessage={() => {}} />
  </MessageSenderProvider>)
  const link = harness.container.querySelector<HTMLElement>('.msg-sender-link')!
  const walker = document.createTreeWalker(link, NodeFilter.SHOW_TEXT)
  const text = walker.nextNode()!
  const label = text.parentElement!
  const edge = label.getBoundingClientRect()
  const first = document.createRange(); first.setStart(text, 0); first.setEnd(text, 2)
  const last = document.createRange(); last.setStart(text, name.length - 1); last.setEnd(text, name.length)
  expect(link.textContent).toBe(name)
  expect(first.getBoundingClientRect().left, 'the initial la is not cropped by centered flex content').toBeGreaterThanOrEqual(edge.left - 0.5)
  expect(label.scrollWidth, 'the long name needs truncation').toBeGreaterThan(label.clientWidth)
  expect(getComputedStyle(label).textOverflow, 'the end is marked with an ellipsis').toBe('ellipsis')
  expect(last.getBoundingClientRect().right).toBeGreaterThan(edge.right)
})

for (const mobile of [false, true]) for (const quoted of [false, true]) {
  it(`prioritizes Claude 1 over a long owner label at ${mobile ? 390 : 760}px (reply=${quoted})`, async () => {
    await i18n.changeLanguage('en-US')
    await page.viewport(mobile ? 390 : 760, 900)
    harness = createReactHarness()
    harness.container.className = 'gugu-skin emlight'
    const width = mobile ? 390 : 447
    harness.container.style.cssText = `position:fixed;left:0;top:100px;width:${width}px;container:gg-chat-list / inline-size` // as MessageList's scroller, which sizes the message actions slot
    const agent = { ...sender, type: 'agent', displayName: 'Claude 1', ownerUserId: 'owner', ownerDisplayName: 'lane-readable1036-c38f-1030-longer-than-any-row' } as MemberProfileCardModel
    const msg = message({ id: 'agent-reply', chat_id: 'group', sender_user_id: 'peer', content: 'Agent reply has enough text to fill the available message column.', is_mine: false, reply_to_message_id: quoted ? 'source' : null, reply_to_sender_user_id: 'peer', reply_to_content: 'Original' })
    await renderWithAppProviders(harness, <MessageSenderProvider message={msg} group>
      <MessageBubble msg={msg} isGroup compactMobile={mobile} memberProfile={agent} memberProfiles={{ peer: agent }}
        onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} onShowMessage={() => {}} />
    </MessageSenderProvider>)
    const name = harness.container.querySelector<HTMLElement>('.msg-sender-link .msg-sender-name')!
    const tag = harness.container.querySelector<HTMLElement>('[data-message-agent-owner]')!
    const row = name.closest<HTMLElement>('[data-message-sender-name]')!
    const text = document.createRange(); text.selectNodeContents(name)
    expect(name.textContent).toBe('Claude 1')
    expect(text.getBoundingClientRect().left, 'name starts inside its clipping box').toBeGreaterThanOrEqual(name.getBoundingClientRect().left - 0.5)
    expect(text.getBoundingClientRect().right, 'the whole short agent name is visible before shortening its owner label').toBeLessThanOrEqual(name.getBoundingClientRect().right + 0.5)
    expect(tag.textContent).toBe("lane-readable1036-c38f-1030-longer-than-any-row's agent")
    const cut = tag.querySelector<HTMLElement>('.truncate')! // Chip cuts its text in its own span
    expect(cut.scrollWidth, 'owner label yields space first').toBeGreaterThan(cut.clientWidth)
    expect(getComputedStyle(cut).textOverflow).toBe('ellipsis')
    harness.container.style.width = '160px'
    await expect.poll(() => row.hasAttribute('data-owner-hidden')).toBe(true)
    expect(name.getBoundingClientRect().left).toBeCloseTo(text.getBoundingClientRect().left, 0)
    expect(getComputedStyle(name).textOverflow).toBe('ellipsis')
    harness.container.style.width = `${width}px`
    await expect.poll(() => row.hasAttribute('data-owner-hidden')).toBe(false)
    expect(text.getBoundingClientRect().right).toBeLessThanOrEqual(name.getBoundingClientRect().right + 0.5)
    if (quoted) expect(row.querySelector('[data-testid="message-reply-quote"]'), 'the quote is not in the name row').toBeNull()
  })
}
