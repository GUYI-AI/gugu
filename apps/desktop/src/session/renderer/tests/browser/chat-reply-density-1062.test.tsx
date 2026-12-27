import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { act } from 'react'
import { createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import type { MemberProfileCardModel } from '@/components/MemberProfileCard'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { OneLineQuote } from '@/components/chat/OneLineQuote'
import { MessageQuoteSourceContext } from '@/components/chat/messageQuoteSource'
import { i18n } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import { composerCardCopy } from '@/lib/composerCardCopy'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@/mobile/phone-shell.css'

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }))
vi.mock('@/hooks/useAgentHarnessIdentity', () => ({ useAgentHarnessIdentity: () => 'codex' }))
const { MessageBubble } = await import('@/components/chat/MessageBubble')
let harness: ReturnType<typeof createReactHarness>
const jumps: string[] = []
afterEach(() => {
  harness?.cleanup(); jumps.length = 0
  document.documentElement.removeAttribute('data-phone-root'); document.documentElement.style.removeProperty('--text-scale')
})
const popup = () => document.querySelector<HTMLElement>('[data-chat-reply-preview-popup]')

async function mount(group: boolean, mobile = false, target: string | null = 'question', selected = false, source: string | null = 'Original question', loaded: ReadonlyMap<string, MessageItem> = new Map(), reply?: string) {
  await page.viewport(mobile ? 390 : 1100, 800)
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  harness.container.style.cssText = `position:fixed;left:10px;top:100px;width:${mobile ? 370 : 900}px;height:600px`
  harness.container.dataset.testid = 'chat-message-list'
  await renderWithAppProviders(harness, <>
    <span data-testid="away" style={{ position: 'fixed', left: 0, top: 0, width: 20, height: 20 }}>.</span>
    <MessageQuoteSourceContext.Provider value={loaded}><MessageBubble msg={message({ id: 'answer', content: reply ?? (selected ? '> [Owner]: Selected excerpt.\nThe actual reply body.' : 'The actual reply body.'), is_mine: false, sender_user_id: 'agent', reply_to_message_id: target, reply_to_sender_user_id: 'owner', reply_to_content: selected ? 'Unselected start. Selected excerpt.' : source })}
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
  expect(words.textContent, 'all table cells and the final word on one line').toBe('Key Value ' + 'A B '.repeat(30) + 'TAIL_MARKER')
  expect(words.scrollWidth, 'cut where the bubble ends').toBeGreaterThan(words.clientWidth)
  expect(getComputedStyle(words).textOverflow).toBe('ellipsis')
  expect(v.quote!.getBoundingClientRect().height, 'one line').toBeLessThanOrEqual(parseFloat(getComputedStyle(v.quote!).lineHeight) + 6 + 0.5)
})

// @@@bubble-quote-width - the owner's report (12-20): a one-letter quote stretched into an empty tint across the bubble,
// and a long quote made a one-character reply a full-width bubble.
const LONG = 'A product question, not urgent: joining a group by its ID only needs one number, so should anyone be able to look it up'
for (const mobile of [false, true]) {
  it(`${mobile ? 'phone' : 'desktop'}: a short quote is as wide as its words, not as the reply under it`, async () => {
    const v = await mount(true, mobile, 'question', false, 'A', new Map(), LONG + ' and read its name before they join?')
    const body = v.bubble.querySelector<HTMLElement>('.gg-md')!
    const words = v.quote!.querySelector<HTMLElement>('.gg-one-line-quote-words')!
    expect(words.scrollWidth, 'the quote is not cut').toBeLessThanOrEqual(words.clientWidth)
    expect(v.quote!.getBoundingClientRect().width, 'no empty tint after the words').toBeLessThan(120)
    expect(body.getBoundingClientRect().width, 'the reply sets the bubble').toBeGreaterThan(mobile ? 200 : 250)
  })

  it(`${mobile ? 'phone' : 'desktop'}: a long quote does not widen a one-character reply's bubble`, async () => {
    const column = mobile ? 370 : 900
    const v = await mount(true, mobile, 'question', false, LONG, new Map(), '1')
    const words = v.quote!.querySelector<HTMLElement>('.gg-one-line-quote-words')!
    const bubble = v.bubble.getBoundingClientRect(), quote = v.quote!.getBoundingClientRect()
    expect(bubble.width, 'the bubble is not the column wide').toBeLessThan(Math.min(0.6 * column, 330))
    expect(words.scrollWidth, 'the quote is cut instead').toBeGreaterThan(words.clientWidth)
    expect(quote.right, 'inside the bubble').toBeLessThanOrEqual(bubble.right + 0.5)
    expect(quote.width, 'a readable line still').toBeGreaterThan(mobile ? 120 : 150)
  })

  it(`${mobile ? 'phone' : 'desktop'}: a long quote over a long reply runs as wide as the reply`, async () => {
    const v = await mount(true, mobile, 'question', false, LONG + ' ' + LONG, new Map(), LONG + ' ' + LONG)
    const body = v.bubble.querySelector<HTMLElement>('.gg-md')!.getBoundingClientRect(), quote = v.quote!.getBoundingClientRect()
    expect(quote.width, 'the quote uses the room the reply gives').toBeGreaterThan(body.width - 2)
    expect(quote.right).toBeLessThanOrEqual(v.bubble.getBoundingClientRect().right + 0.5)
  })
}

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
  { what: 'a code block alone', source: '```\npnpm -s lint:source && pnpm typecheck\n```', shown: 'pnpm -s lint:source && pnpm typecheck' },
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

it('a retracted original reads as gone, the same before it is loaded and after, and pressing the line still goes there', async () => {
  const gone = 'Message no longer available'
  // Not loaded: the reply's preview of a retracted original has no words, which the server guarantees only after
  // migration 20261219182500_close_message_retraction (retracted rows become deleted ones, and the preview skips them).
  let v = await mount(true, false, 'question', false, null)
  expect(v.quote!.querySelector('.gg-one-line-quote-words')!.textContent, 'before it is loaded').toBe(gone)
  harness.cleanup()
  // Loaded: the reply still holds the preview it came with, and the loaded original says it is retracted.
  const retracted = message({ id: 'question', content: '', retracted_at: '2026-12-19T01:00:00.000Z', sender_user_id: 'owner' })
  v = await mount(true, false, 'question', false, 'Original question', new Map([['question', retracted]]))
  expect(v.quote!.querySelector('.gg-one-line-quote-words')!.textContent, 'after it is loaded').toBe(gone)
  expect(v.quote!.textContent).not.toContain('Original question')
  await act(async () => { await userEvent.click(v.quote!.querySelector('button')!) })
  expect(jumps).toEqual(['question'])
})

it('a loaded message of another chat with the same id is not taken for the original', async () => {
  const elsewhere = message({ id: 'question', chat_id: 'another-chat', content: '', retracted_at: '2026-12-19T01:00:00.000Z', sender_user_id: 'owner' })
  const v = await mount(true, false, 'question', false, 'Original question', new Map([['question', elsewhere]]))
  expect(v.quote!.querySelector('.gg-one-line-quote-words')!.textContent).toBe('Original question')
})

it('a reply that is itself retracted shows its placeholder alone, without the line it quoted', async () => {
  await page.viewport(1100, 800)
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  await renderWithAppProviders(harness, <MessageBubble msg={message({ id: 'answer', content: '', retracted_at: '2026-12-19T01:00:00.000Z', is_mine: false, sender_user_id: 'agent', reply_to_message_id: 'question', reply_to_sender_user_id: 'owner', reply_to_content: 'Original question' })}
    memberProfiles={{ owner: { displayName: 'Owner' } } as unknown as Record<string, MemberProfileCardModel>} isGroup
    onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} onShowMessage={() => {}} />)
  expect(harness.container.textContent).toContain(i18n.t('message.retracted', { ns: 'messaging' }))
  expect(harness.container.querySelector('[data-testid="message-reply-quote"]')).toBeNull()
  expect(harness.container.textContent).not.toContain('Original question')
})

it('a quoted Agent card is named by its head, led by its mark, with its words after', async () => {
  const v = await mount(true, false, 'question', false, '{"v":1,"type":"task","text":"Ship the release notes"}')
  const open = v.quote!.querySelector<HTMLElement>('.gg-one-line-quote-open')!
  expect(v.quote!.querySelector('.gg-one-line-quote-name')!.textContent).toBe(i18n.t(composerCardCopy.task.head, { ns: 'messaging' }))
  expect(v.quote!.querySelector('.gg-one-line-quote-words')!.textContent).toBe('Ship the release notes')
  const [bar, mark, text] = [...open.children]
  expect(bar!.classList.contains('gg-one-line-quote-bar')).toBe(true)
  expect(text!.classList.contains('gg-one-line-quote-text')).toBe(true)
  expect(mark!.getBoundingClientRect().width, 'the card\'s mark stands between the bar and the head').toBeGreaterThan(0)
})

it('on desktop Tab walks the bubble in order to the line, and Enter opens it', async () => {
  const v = await mount(true)
  const open = v.quote!.querySelector<HTMLButtonElement>('button')!
  // Real key presses from outside the bubble: the line is reached in document order, nothing is taken out of the way.
  const order = [...harness.container.querySelectorAll<HTMLElement>('button, a[href], input, textarea, [tabindex]')]
    .filter(el => el.tabIndex >= 0 && el.getClientRects().length > 0)
  const steps = order.indexOf(open) + 1
  expect(steps, 'the line is in the tab order').toBeGreaterThan(0)
  await act(async () => { await userEvent.click(harness.container.querySelector<HTMLElement>('[data-testid="away"]')!) })
  for (let i = 0; i < steps; i++) await act(async () => { await userEvent.tab() })
  expect(document.activeElement, `Tab reaches the quote line after ${steps} presses`).toBe(open)
  expect(getComputedStyle(open).outlineStyle, 'and shows where focus is').not.toBe('none')
  await act(async () => { await userEvent.keyboard('{Enter}') })
  expect(jumps).toEqual(['question'])
})

/**
 * The blank between the last two inked runs of a sender ("…" then "："), read from a screenshot: what the reader sees,
 * whatever the line does to get there. Ink is what stands apart from the line's own background (its first pixel).
 */
async function colonGap(sender: HTMLElement): Promise<number> {
  const shot: unknown = await page.screenshot({ element: sender, base64: true, save: false })
  const base64 = typeof shot === 'string' ? shot : (shot as { base64: string }).base64
  const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob())
  const canvas = new OffscreenCanvas(image.width, image.height), context = canvas.getContext('2d')!
  context.drawImage(image, 0, 0)
  const { data } = context.getImageData(0, 0, image.width, image.height)
  const runs: Array<[number, number]> = []
  for (let x = 0; x < image.width; x++) {
    let inked = false
    for (let y = 0; y < image.height && !inked; y++) {
      const at = (y * image.width + x) * 4
      inked = Math.abs(data[at]! - data[0]!) + Math.abs(data[at + 1]! - data[1]!) + Math.abs(data[at + 2]! - data[2]!) > 120
    }
    if (!inked) continue
    const last = runs.at(-1)
    if (last && last[1] === x - 1) last[1] = x
    else runs.push([x, x])
  }
  const [before, colon] = runs.slice(-2)
  return (colon![0] - before![1] - 1) * sender.getBoundingClientRect().width / image.width
}

const LONG_NAME = '产品设计组-月魁的超长显示名字用来测试省略'
async function mountNames(width: number, quoted = '名字最多占这一行的四成，原话照样露出来') {
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  harness.container.style.cssText = `position:fixed;left:0;top:0;width:${width}px;container:gg-chat-list / inline-size`
  const reply = (id: string, sender: string) => <MessageBubble msg={message({ id, content: '收到', is_mine: false, sender_user_id: 'agent', reply_to_message_id: `${id}-q`, reply_to_sender_user_id: sender, reply_to_content: quoted })}
    memberProfiles={{ long: { displayName: LONG_NAME }, short: { displayName: '产品设计…' } } as unknown as Record<string, MemberProfileCardModel>}
    isGroup compactMobile={width < 400} onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} onShowMessage={() => {}} />
  await renderWithAppProviders(harness, <>{reply('cut', 'long')}{reply('written', 'short')}</>)
  const [cut, written] = [...harness.container.querySelectorAll<HTMLElement>('.gg-one-line-quote-sender')]
  return { cut: cut!, written: written!, name: cut!.querySelector<HTMLElement>('.gg-one-line-quote-name')! }
}
const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 50))))

it.each([347, 900])('under a short reply a long sender name gives way to the quoted words (%ipx)', async (width) => {
  await page.viewport(width + 20, 600)
  const { cut } = await mountNames(width)
  await settle()
  const text = cut.parentElement!.getBoundingClientRect().width
  expect(cut.getBoundingClientRect().width, 'the name takes at most two fifths').toBeLessThanOrEqual(0.4 * text + 1)
  expect(cut.nextElementSibling!.getBoundingClientRect().width, 'the words take the rest').toBeGreaterThanOrEqual(0.55 * text)
})

it.each([347, 900])('a long sender name takes the room short quoted words leave (%ipx)', async (width) => {
  await page.viewport(width + 20, 600)
  const { cut } = await mountNames(width, '好的')
  await settle()
  const words = cut.nextElementSibling as HTMLElement
  expect(words.scrollWidth, 'the words are whole').toBeLessThanOrEqual(words.clientWidth)
  expect(cut.getBoundingClientRect().width, 'the name is not held to its share').toBeGreaterThan(0.6 * cut.parentElement!.getBoundingClientRect().width)
})

// The colon after a cut name sits where it sits after a name that is written with "…": compared with that, not with a
// sum of character widths.
it.each([347, 900])('a cut sender name ends at its ellipsis, so the colon follows it (%ipx)', async (width) => {
  await page.viewport(width + 20, 600)
  const { cut, written, name } = await mountNames(width)
  await settle()
  expect(name.scrollWidth, 'the name is cut').toBeGreaterThan(name.clientWidth)
  expect(await colonGap(cut), 'no more blank before the colon than after a written ellipsis').toBeLessThanOrEqual(await colonGap(written) + 1)
})

it('the colon follows the ellipsis again when the text grows to 1.25x while the line is shown', async () => {
  await page.viewport(367, 600)
  document.documentElement.setAttribute('data-phone-root', '')
  document.documentElement.style.setProperty('--text-scale', '1')
  const { cut, written, name } = await mountNames(347)
  await settle()
  const before = parseFloat(getComputedStyle(name).fontSize)
  document.documentElement.style.setProperty('--text-scale', '1.25')
  await settle()
  expect(parseFloat(getComputedStyle(name).fontSize), 'the text grew').toBeGreaterThan(before)
  expect(name.scrollWidth, 'the name is cut').toBeGreaterThan(name.clientWidth)
  expect(await colonGap(cut), 'no more blank before the colon than after a written ellipsis').toBeLessThanOrEqual(await colonGap(written) + 1)
})
