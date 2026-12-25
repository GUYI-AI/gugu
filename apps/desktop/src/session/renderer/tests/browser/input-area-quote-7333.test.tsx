/**
 * #7333 输入框上方的引用(ChatMessageComposer 的 quoteContent 条):电脑上也是一行 28(OneLineQuote `bar`),宽度跟着内容、
 * 最宽 560、不超过输入框、与输入框左对齐;引用图片带 20 的缩略图;悄悄话同样一行,放不下时引用换到下一行;取消引用的回调照旧。
 * 渲染的是真 ChatMessageComposer(同 input-area-mention-escape 的挂法),判 getComputedStyle 和位置。
 * 已发出的引用(气泡里的那一条)是另一个元素,判据在 im-message-meta-7333.test.tsx。
 * 手机上同一条引用占满一行宽,输入区加键盘才放得进屏高的 5/9。
 */
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { i18n, LocalizationProvider, setLocalePreference } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { ChatStoreProvider } from '@/store/chatContext'
import { chatStore, displayIdentity } from '../../../../../../../tests/support/testHarness'

const LONG = '这一段被引用的原话很长很长,长到引用预览一定放不下,只能在末尾收成省略号。'.repeat(2)
let root: Root | null = null
let host: HTMLDivElement | null = null
afterEach(() => {
  root?.unmount()
  host?.remove()
  root = null
  host = null
})

describe('the composer\'s quote preview in the master\'s tiers (#7333)', () => {
  const renderDesktop = async (width: number, props: Partial<Parameters<typeof ChatMessageComposer>[0]>, whisper = false) => {
    await page.viewport(1280, 800)
    setLocalePreference('zh-CN')
    host = document.createElement('div')
    host.style.width = `${width}px`
    document.body.appendChild(host)
    root = createRoot(host)
    const store = chatStore(whisper ? { draftWhispers: { room: 'ada' }, identitiesById: { ada: displayIdentity('ada', { display_name: '杨小满' }) } } : {})
    root.render(<LocalizationProvider><ChatStoreProvider value={store}><ChatMessageComposer chatId={whisper ? 'room' : undefined} onSend={vi.fn(async () => {})} {...props} /></ChatStoreProvider></LocalizationProvider>)
    await until('the desktop quote line rendered', () => !!host!.querySelector('[data-testid="composer-quote"]'))
    return host.querySelector<HTMLElement>('[data-testid="composer-quote"]')!
  }
  const input = () => host!.querySelector<HTMLElement>('[data-chat-composer-host] .gg-composer-context')!.nextElementSibling as HTMLElement

  it('on desktop the quote is one 28px line as wide as its words, up to 560, cut at the end; cancel still drops the quote', async () => {
    const onQuoteConsumed = vi.fn()
    const short = await renderDesktop(720, { quoteContent: { messageId: 'msg-0', senderName: '林知夏', content: '周六几点集合？' }, onQuoteConsumed })
    expect(short.dataset.variant).toBe('bar')
    expect(short.getBoundingClientRect().height).toBe(28)
    expect(getComputedStyle(short.querySelector('.gg-one-line-quote-sender')!).fontWeight).toBe('600')
    expect(short.getBoundingClientRect().width, 'a short quote is as wide as its words').toBeLessThan(260)
    expect(short.getBoundingClientRect().left, 'left-aligned with the input').toBe(input().getBoundingClientRect().left)
    await page.getByRole('button', { name: i18n.t('composer.cancelQuote', { ns: 'messaging' }) }).click()
    expect(onQuoteConsumed).toHaveBeenCalledTimes(1)
    root!.unmount(); host!.remove()

    const long = await renderDesktop(720, { quoteContent: { messageId: 'msg-0', senderName: '林知夏', content: LONG }, onQuoteConsumed })
    const words = long.querySelector<HTMLElement>('.gg-one-line-quote-words')!
    expect(Math.round(long.getBoundingClientRect().width), 'the line stops at 560').toBe(560)
    expect(words.scrollWidth, 'the long excerpt was not cut').toBeGreaterThan(words.clientWidth)
    expect(getComputedStyle(words).textOverflow).toBe('ellipsis')
    root!.unmount(); host!.remove()

    const narrow = await renderDesktop(400, { quoteContent: { messageId: 'msg-0', senderName: '林知夏', content: LONG }, onQuoteConsumed })
    expect(narrow.getBoundingClientRect().right, 'never wider than the input').toBeLessThanOrEqual(input().getBoundingClientRect().right)
  })

  it('on desktop a whisper is the same line beside the quote, and the quote wraps below it when the two do not fit', async () => {
    const quoteContent = { messageId: 'msg-0', senderName: '林知夏', content: '周六几点集合？我想早点到帮忙布置' }
    const lineOf = (testId: string) => host!.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!
    let quote = await renderDesktop(720, { quoteContent }, true)
    const whisper = lineOf('composer-whisper')
    expect(whisper.getBoundingClientRect().height).toBe(28)
    expect(whisper.textContent).toBe('悄悄话给 杨小满：只有你们两人能看到')
    expect(whisper.querySelector('.gg-one-line-quote-bar'), 'the eye stands where a quote has its bar').toBeNull()
    expect(quote.getBoundingClientRect().top, 'side by side when they fit').toBe(whisper.getBoundingClientRect().top)
    root!.unmount(); host!.remove()
    quote = await renderDesktop(440, { quoteContent }, true)
    expect(quote.getBoundingClientRect().top, 'the quote wraps below the whisper').toBeGreaterThan(lineOf('composer-whisper').getBoundingClientRect().bottom)
  })

  it('on desktop a quoted picture shows as a 20px thumbnail after the bar, the line staying 28px', async () => {
    const attachment = { kind: 'image' as const, fileName: 'shot.png', mimeType: 'image/png', sizeBytes: 1000, source: { kind: 'url' as const, url: 'https://files.test/shot.png' } }
    const quote = await renderDesktop(720, { quoteContent: { messageId: 'msg-0', senderName: '林知夏', content: '[图片]', attachment } })
    const thumb = quote.querySelector<HTMLElement>('[data-testid="quote-thumb"]')!
    expect([thumb.getBoundingClientRect().width, thumb.getBoundingClientRect().height]).toEqual([20, 20])
    expect(thumb.previousElementSibling?.className, 'after the bar').toBe('gg-one-line-quote-bar')
    expect(quote.getBoundingClientRect().height).toBe(28)
    expect(quote.querySelector('.gg-one-line-quote-words')!.textContent).toBe('[图片]')
  })

  it('on a phone the quote is one 28px line: a bar, the sender in bold, the excerpt cut off; cancel still drops the quote', async () => {
    await page.viewport(390, 844)
    setLocalePreference('zh-CN')
    const onQuoteConsumed = vi.fn()
    host = document.createElement('div')
    host.style.width = '366px'
    document.body.appendChild(host)
    root = createRoot(host)
    root.render(
      <LocalizationProvider>
        <ChatMessageComposer onSend={vi.fn(async () => {})} quoteContent={{ messageId: 'msg-0', senderName: '林知夏', content: LONG }} onQuoteConsumed={onQuoteConsumed} />
      </LocalizationProvider>,
    )
    await until('the phone quote line rendered', () => !!host!.querySelector('[data-testid="phone-composer-quote"]'))
    const line = host.querySelector<HTMLElement>('[data-testid="phone-composer-quote"]')!
    expect(line.dataset.variant).toBe('bar')
    expect(line.getBoundingClientRect().height).toBe(28)
    expect(line.querySelector('.gg-one-line-quote-bar')!.getBoundingClientRect().width).toBe(2)
    expect(line.querySelector('svg:not(button svg)'), 'the bar replaces the reply arrow').toBeNull()
    const text = line.querySelector<HTMLElement>('.gg-one-line-quote-text')!
    expect(text.textContent).toContain('林知夏')
    expect(text.textContent).toContain(LONG)
    expect(getComputedStyle(line.querySelector('.gg-one-line-quote-sender')!).fontWeight).toBe('600')
    const words = line.querySelector<HTMLElement>('.gg-one-line-quote-words')!
    expect(getComputedStyle(words).textOverflow).toBe('ellipsis')
    expect(words.scrollWidth, 'the long excerpt was not cut').toBeGreaterThan(words.clientWidth)
    expect(line.getBoundingClientRect().right).toBeLessThanOrEqual(host.getBoundingClientRect().right)
    await page.getByRole('button', { name: i18n.t('composer.cancelQuote', { ns: 'messaging' }) }).click()
    expect(onQuoteConsumed).toHaveBeenCalledTimes(1)
  })

  it.each(['1', '1.25'])('on a phone a long sender takes at most 40% of the quote line, at %sx text, and the excerpt still shows', async scale => {
    await page.viewport(347, 754)
    setLocalePreference('zh-CN')
    document.documentElement.style.setProperty('--text-scale', scale)
    host = document.createElement('div')
    host.style.width = '323px'
    document.body.appendChild(host)
    root = createRoot(host)
    const sender = '支付对账与财务月结核对智能体（华东区）'
    root.render(
      <LocalizationProvider>
        <ChatMessageComposer onSend={vi.fn(async () => {})} quoteContent={{ messageId: 'msg-0', senderName: sender, content: LONG }} onQuoteConsumed={vi.fn()} />
      </LocalizationProvider>,
    )
    try {
      await until('the phone quote line rendered', () => !!host!.querySelector('[data-testid="phone-composer-quote"]'))
      const line = host.querySelector<HTMLElement>('[data-testid="phone-composer-quote"]')!
      const text = line.querySelector<HTMLElement>('.gg-one-line-quote-text')!
      const who = line.querySelector<HTMLElement>('.gg-one-line-quote-sender')!
      const name = line.querySelector<HTMLElement>('.gg-one-line-quote-name')!
      const words = line.querySelector<HTMLElement>('.gg-one-line-quote-words')!
      expect(name.textContent).toBe(sender)
      // The name is cut with an ellipsis, the colon after it stays, and the excerpt has the rest of the line.
      expect(who.getBoundingClientRect().width).toBeLessThanOrEqual(text.getBoundingClientRect().width * 0.4 + 0.5)
      expect(getComputedStyle(name).textOverflow).toBe('ellipsis')
      expect(name.scrollWidth).toBeGreaterThan(name.clientWidth)
      expect(who.textContent!.endsWith('：')).toBe(true)
      expect(name.getBoundingClientRect().right).toBeLessThan(who.getBoundingClientRect().right)
      expect(words.getBoundingClientRect().width).toBeGreaterThanOrEqual(text.getBoundingClientRect().width * 0.6 - 0.5)
    } finally {
      document.documentElement.style.removeProperty('--text-scale')
    }
  })
})
