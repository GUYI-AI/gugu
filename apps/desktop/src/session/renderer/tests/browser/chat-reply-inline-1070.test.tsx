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
  it(`${mobile ? 'phone' : 'desktop'} ${scenario.label}: the reply mark shares an existing row without adding message height`, async () => {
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
    const mark = reply.querySelector<HTMLElement>('.gg-chat-reply-jump')!
    const rowSelector = mobile ? '[data-message-time]' : scenario.row
    const row = reply.querySelector<HTMLElement>(rowSelector)!
    const messageBody = reply.querySelector<HTMLElement>('[data-testid="message-bubble-action-target"]')!
    expect(row.contains(mark), 'the mark belongs to the existing sender or time row').toBe(true)
    const a = mark.getBoundingClientRect(), b = row.getBoundingClientRect(), box = messageBody.getBoundingClientRect()
    expect(Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2), 'mark and metadata share a baseline row').toBeLessThanOrEqual(1)
    expect(a.left, 'mark stays inside the bubble').toBeGreaterThanOrEqual(box.left)
    expect(a.right).toBeLessThanOrEqual(box.right)
    expect(reply.getBoundingClientRect().height, 'a short reply adds no standalone line').toBe(control.getBoundingClientRect().height)
    if (rowSelector === '[data-message-time]') {
      // The time is the row's text; a star control may follow it.
      const time = [...row.childNodes].find(node => node.nodeType === Node.TEXT_NODE)!
      const range = document.createRange(); range.selectNodeContents(time)
      expect(a.right, 'reply mark comes before the timestamp').toBeLessThanOrEqual(range.getBoundingClientRect().left + 0.5)
    }
  })
}

it.each([false, true])('keeps a card reply in its existing timestamp row (mobile=%s)', async (mobile) => {
  await page.viewport(mobile ? 390 : 1100, 800)
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  harness.container.style.width = mobile ? '370px' : '900px'
  const content = serializeComposerCard({ v: 1, type: 'task', text: 'Task', agentUserId: 'peer', agentName: 'Peer', agentType: 'codex', sessionId: 'session', projectId: 'project', deviceId: 'device', machineLabel: 'This computer' })
  const card = (reply: boolean) => <MessageBubble msg={message({ id: reply ? 'card-reply' : 'card', content_type: 'card', content, is_mine: true, reply_to_message_id: reply ? 'source' : null, reply_to_sender_user_id: 'peer', reply_to_content: 'Original' })}
    memberProfiles={{ peer: sender }} compactMobile={mobile} isGroup onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} />
  await renderWithAppProviders(harness, <>{card(false)}{card(true)}</>)
  const [control, reply] = harness.container.querySelectorAll<HTMLElement>('[data-testid="composer-card"]')
  const mark = reply.querySelector<HTMLElement>('.gg-chat-reply-jump')!
  expect(mark.parentElement!.closest('button'), 'the reply action is not nested inside the card action').toBeNull()
  const row = mark.parentElement!.parentElement!
  expect(row.textContent).toMatch(/\d{1,2}:\d{2}/)
  expect(row.getBoundingClientRect().height, 'the card timestamp remains one line').toBeLessThanOrEqual(20)
  expect(reply.getBoundingClientRect().height).toBe(control.getBoundingClientRect().height)
})

it.each([{ mobile: true, width: 370 }, { mobile: false, width: 240 }, { mobile: false, width: 320 }])('keeps the start of a clickable long name visible with end ellipsis and an inline reply mark ($mobile/$width)', async ({ mobile, width }) => {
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
  const mark = harness.container.querySelector<HTMLElement>('.gg-chat-reply-jump')!.getBoundingClientRect()
  const row = harness.container.querySelector<HTMLElement>(mobile ? '[data-message-time]' : '[data-message-sender-name]')!.getBoundingClientRect()
  expect(mark.width).toBe(mobile ? 14 : 18)
  if (!mobile) expect(mark.left).toBeGreaterThanOrEqual(edge.right)
  expect(mark.right).toBeLessThanOrEqual(row.right + 0.5)
  expect(mark.top).toBeGreaterThanOrEqual(row.top - 0.5)
  expect(mark.bottom).toBeLessThanOrEqual(row.bottom + 0.5)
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
    const mark = row.querySelector<HTMLElement>('.gg-chat-reply-jump')
    expect(!!mark).toBe(quoted && !mobile)
    if (mark) {
      expect(mark.getBoundingClientRect().width).toBe(18)
      expect(mark.getBoundingClientRect().right).toBeLessThanOrEqual(row.getBoundingClientRect().right + 0.5)
    }
    harness.container.style.width = '160px'
    await expect.poll(() => row.hasAttribute('data-owner-hidden')).toBe(true)
    expect(name.getBoundingClientRect().left).toBeCloseTo(text.getBoundingClientRect().left, 0)
    expect(getComputedStyle(name).textOverflow).toBe('ellipsis')
    if (quoted && !mobile) expect(name.scrollWidth).toBeGreaterThan(name.clientWidth)
    if (mark) expect(mark.getBoundingClientRect().right).toBeLessThanOrEqual(row.getBoundingClientRect().right + 0.5)
    harness.container.style.width = `${width}px`
    await expect.poll(() => row.hasAttribute('data-owner-hidden')).toBe(false)
    expect(text.getBoundingClientRect().right).toBeLessThanOrEqual(name.getBoundingClientRect().right + 0.5)
  })
}
