import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { act } from 'react'
import { createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import type { MemberProfileCardModel } from '@/components/MemberProfileCard'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { OneLineQuote } from '@/components/chat/OneLineQuote'
import { MessageQuoteSourceContext } from '@/components/chat/messageQuoteSource'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }))
vi.mock('@/hooks/useAgentHarnessIdentity', () => ({ useAgentHarnessIdentity: () => 'codex' }))
const { MessageBubble } = await import('@/components/chat/MessageBubble')
let harness: ReturnType<typeof createReactHarness>
const jumps: string[] = []
afterEach(() => { harness?.cleanup(); jumps.length = 0 })
const popup = () => document.querySelector<HTMLElement>('[data-chat-reply-preview-popup]')

async function mount(group: boolean, mobile = false, target: string | null = 'question', selected = false, source: string | null = 'Original question', loaded: ReadonlyMap<string, MessageItem> = new Map()) {
  await page.viewport(mobile ? 390 : 1100, 800)
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  harness.container.style.cssText = `position:fixed;left:10px;top:100px;width:${mobile ? 370 : 900}px;height:600px`
  harness.container.dataset.testid = 'chat-message-list'
  await renderWithAppProviders(harness, <>
    <span data-testid="away" style={{ position: 'fixed', left: 0, top: 0, width: 20, height: 20 }}>.</span>
    <MessageQuoteSourceContext.Provider value={loaded}><MessageBubble msg={message({ id: 'answer', content: selected ? '> [Owner]: Selected excerpt.\nThe actual reply body.' : 'The actual reply body.', is_mine: false, sender_user_id: 'agent', reply_to_message_id: target, reply_to_sender_user_id: 'owner', reply_to_content: selected ? 'Unselected start. Selected excerpt.' : source })}
      memberProfiles={{ owner: { displayName: 'Owner' } } as unknown as Record<string, MemberProfileCardModel>}
      isGroup={group} compactMobile={mobile}
      onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}}
      onShowMessage={(id) => jumps.push(id)} /></MessageQuoteSourceContext.Provider>
  </>)
  return {
    bubble: harness.container.querySelector<HTMLElement>('[data-testid="message-bubble-action-target"]')!,
    quote: harness.container.querySelector<HTMLElement>('[data-testid="message-reply-quote"]'),
  }
}

for (const mobile of [false, true]) {
  it.each([false, true])(`${mobile ? 'phone' : 'desktop'}: the quoted message is one line at the top of the bubble, and pressing it goes there (group=%s)`, async (group) => {
    const v = await mount(group, mobile)
    expect(v.quote!.textContent).toBe('Owner: Original question')
    expect(v.quote!.dataset.variant).toBe('inline')
    const body = v.bubble.querySelector<HTMLElement>('.gg-md')!
    expect(v.quote!.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING, 'the quote comes before the reply').toBeTruthy()
    expect(v.quote!.getBoundingClientRect().bottom).toBeLessThanOrEqual(body.getBoundingClientRect().top + 0.5)
    expect(v.bubble.querySelector('[data-message-time] button, [data-message-sender-name] button:not(.msg-sender-link)'), 'no separate reply mark is left').toBeNull()
    await act(async () => { await userEvent.hover(v.quote!) })
    expect(popup(), 'there is no hover preview').toBeNull()
    await act(async () => { await userEvent.click(v.quote!.querySelector('button')!) })
    expect(jumps).toEqual(['question'])
  })
}

it.each([false, true])('does not create a quote from author or preview text without a reply target (group=%s)', async (group) => {
  const v = await mount(group, false, null)
  expect(v.quote).toBeNull()
})

it.each([false, true])('an excerpt reply quotes the words picked, once (group=%s)', async (group) => {
  const v = await mount(group, false, 'question', true)
  expect(v.quote!.textContent).toBe('Owner: Selected excerpt.')
  expect(document.body.textContent?.match(/Selected excerpt\./g)).toHaveLength(1)
  expect(document.body.textContent).not.toContain('Unselected start.')
  expect(v.bubble.textContent).toContain('The actual reply body.')
})

it.each([false, true])('a long Markdown source is one plain line cut with an ellipsis (group=%s)', async group => {
  const source = '| Key | Value |\n| --- | --- |\n' + '| **A** | B |\n'.repeat(30) + 'TAIL_MARKER'
  const v = await mount(group, false, 'question', false, source)
  const words = v.quote!.querySelector<HTMLElement>('.gg-one-line-quote-words')!
  expect(v.quote!.querySelector('table, strong')).toBeNull()
  expect(words.textContent!.endsWith('…'), 'cut').toBe(true)
  expect(getComputedStyle(words).textOverflow).toBe('ellipsis')
  expect(v.quote!.getBoundingClientRect().height, 'one line').toBeLessThanOrEqual(parseFloat(getComputedStyle(v.quote!).lineHeight) + 6 + 0.5)
})

it('the reply line in a bubble and the reply line over a draft are the same component in two looks', async () => {
  await page.viewport(600, 400)
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  harness.container.style.cssText = 'position:fixed;left:10px;top:10px;width:320px'
  await renderWithAppProviders(harness, <>
    <OneLineQuote variant="bar" testId="bar" sender="Owner" text="Original question" />
    <OneLineQuote variant="inline" testId="inline" sender="Owner" text="Original question" />
    <OneLineQuote variant="inline" mine testId="mine" sender="Owner" text="Original question" />
  </>)
  const [bar, inline, mine] = ['bar', 'inline', 'mine'].map(id => harness.container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!)
  expect(bar.getBoundingClientRect().height, 'over a draft: 28px').toBe(28)
  expect(getComputedStyle(bar).borderTopWidth, 'over a draft: outlined').toBe('1px')
  expect(getComputedStyle(bar).backgroundColor).toBe('rgba(0, 0, 0, 0)')
  expect(getComputedStyle(inline).borderTopWidth, 'in a bubble: no outline').toBe('0px')
  expect(getComputedStyle(inline).backgroundColor, 'in a bubble: a tint').not.toBe('rgba(0, 0, 0, 0)')
  expect(getComputedStyle(mine).backgroundColor, 'the own bubble has its own tint').not.toBe(getComputedStyle(inline).backgroundColor)
  for (const line of [bar, inline]) {
    expect(line.querySelector('.gg-one-line-quote-bar')!.getBoundingClientRect().width, 'both are led by the 2px bar').toBe(2)
    expect(line.querySelector('svg'), 'neither has the reply arrow').toBeNull()
    expect(getComputedStyle(line.querySelector('.gg-one-line-quote-sender')!).fontWeight).toBe('600')
  }
  const inlineBar = inline.querySelector<HTMLElement>('.gg-one-line-quote-bar')!.getBoundingClientRect(), box = inline.getBoundingClientRect()
  expect(inlineBar.height, 'in a bubble the bar runs the height of the line').toBe(box.height - 6)
})

const IMAGE = '[附件] screenshot.png (image/png)\n[Size] 169267\n[Kind] image'
const FILE = '[附件] release-plan.pdf (application/pdf)\n[Size] 169267\n[Kind] file'
const VOICE = '[附件] voice.m4a (audio/mp4)\n[语音] durationMs=5000\n[转写] 九点东门见'
it.each([
  { what: 'a code block alone', source: '```\npnpm -s lint:source && pnpm typecheck\n```', shown: 'pnpm -s lint:source && p…' },
  { what: 'Chinese around a code block', source: '跑这个看看：\n```\npnpm test\n```\n不行再说', shown: '跑这个看看：不行再说' },
  { what: 'words around a code block', source: 'Run this:\n```\npnpm test\n```\n\n  then   tell me', shown: 'Run this: then tell me' },
  { what: 'a picture', source: IMAGE, shown: '[Image]' },
  { what: 'a file', source: FILE, shown: '[File] release-plan.pdf' },
  { what: 'a voice message', source: VOICE, shown: '[Voice message]' },
  { what: 'a message no longer there', source: null, shown: 'Message no longer available' },
])('quoting $what never leaves the words after the name empty', async ({ source, shown }) => {
  const v = await mount(true, false, 'question', false, source)
  expect(v.quote!.querySelector('.gg-one-line-quote-words')!.textContent).toBe(shown)
})

it('a retracted message is quoted as retracted, and pressing the line still goes to where it was', async () => {
  const retracted = message({ id: 'question', content: '', retracted_at: '2026-12-19T01:00:00.000Z', sender_user_id: 'owner' })
  const v = await mount(true, false, 'question', false, 'Original question', new Map([['question', retracted]]))
  expect(v.quote!.querySelector('.gg-one-line-quote-words')!.textContent).toBe('Message retracted')
  expect(v.quote!.textContent).not.toContain('Original question')
  await act(async () => { await userEvent.click(v.quote!.querySelector('button')!) })
  expect(jumps).toEqual(['question'])
})

it('on desktop the line is reached with Tab and opened with Enter', async () => {
  const v = await mount(true)
  const open = v.quote!.querySelector<HTMLButtonElement>('button')!
  harness.container.querySelectorAll<HTMLElement>('button, [tabindex]').forEach(el => { if (el !== open && !el.contains(open)) el.setAttribute('tabindex', '-1') })
  await act(async () => { await userEvent.click(harness.container.querySelector<HTMLElement>('[data-testid="away"]')!) })
  await act(async () => { await userEvent.tab() })
  expect(document.activeElement, 'Tab reaches the quote line').toBe(open)
  expect(getComputedStyle(open).outlineStyle, 'and shows where focus is').not.toBe('none')
  await act(async () => { await userEvent.keyboard('{Enter}') })
  expect(jumps).toEqual(['question'])
})

it.each([347, 900])('a cut sender name ends at its ellipsis, so the colon follows it (%ipx)', async (width) => {
  await page.viewport(width + 20, 600)
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  harness.container.style.cssText = `position:fixed;left:0;top:0;width:${width}px;container:gg-chat-list / inline-size`
  await renderWithAppProviders(harness, <MessageBubble msg={message({ id: 'answer', content: '收到', is_mine: false, sender_user_id: 'agent', reply_to_message_id: 'question', reply_to_sender_user_id: 'owner', reply_to_content: '名字最多占这一行的四成，原话照样露出来' })}
    memberProfiles={{ owner: { displayName: '产品设计组-月魁的超长显示名字用来测试省略' } } as unknown as Record<string, MemberProfileCardModel>}
    isGroup compactMobile={width < 400} onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} onShowMessage={() => {}} />)
  const name = harness.container.querySelector<HTMLElement>('.gg-one-line-quote-name')!
  expect(name.scrollWidth, 'the name is cut').toBeGreaterThan(name.clientWidth)
  const text = name.firstChild as Text, box = name.getBoundingClientRect().width
  const probe = document.createElement('span'); probe.textContent = '…'; name.after(probe)
  const ellipsis = probe.getBoundingClientRect().width; probe.remove()
  const range = document.createRange(); range.setStart(text, 0)
  let fit = 0, end = 0
  for (const char of text.data) { end += char.length; range.setEnd(text, end); const w = range.getBoundingClientRect().width; if (w + ellipsis > box + 0.5) break; fit = w }
  expect(box - (fit + ellipsis), 'no blank between the ellipsis and the colon').toBeLessThan(1)
})
