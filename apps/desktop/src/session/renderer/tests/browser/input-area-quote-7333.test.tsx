/**
 * #7333 输入框上方的引用预览(ChatMessageComposer 的 quoteContent 条):标题与摘录 = 紧凑界面 14/20,宽度上限 240、省略号、
 * 取消引用的回调照旧。渲染的是真 ChatMessageComposer(同 input-area-mention-escape 的挂法),判 getComputedStyle。
 * 已发出的引用(气泡里的那一条)是另一个元素,判据在 im-message-meta-7333.test.tsx。
 * 手机上同一条引用是输入框上方的一行(OneLineQuote `bar`,高 28),输入区加键盘才放得进屏高的 5/9。
 */
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { i18n, LocalizationProvider, setLocalePreference } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import { until } from '../../../../../../../tests/support/awaitCondition'

const COMPACT = { size: 14, leading: 20 } as const
const LONG = '这一段被引用的原话很长很长,长到引用预览一定放不下,只能在末尾收成省略号。'.repeat(2)
const px = (value: string) => Number.parseFloat(value) || 0
const tier = (element: Element | null) => {
  if (!element) return null
  const style = getComputedStyle(element)
  return { size: px(style.fontSize), leading: Math.round(px(style.lineHeight)) }
}

let root: Root | null = null
let host: HTMLDivElement | null = null
afterEach(() => {
  root?.unmount()
  host?.remove()
  root = null
  host = null
})

describe('the composer\'s quote preview in the master\'s tiers (#7333)', () => {
  it('title and excerpt read 14/20; the strip stays within 240 and cuts the long excerpt; cancel still drops the quote', async () => {
    await page.viewport(1280, 800)
    setLocalePreference('zh-CN')
    const onQuoteConsumed = vi.fn()
    host = document.createElement('div')
    host.style.width = '720px'
    document.body.appendChild(host)
    root = createRoot(host)
    root.render(
      <LocalizationProvider>
        <ChatMessageComposer onSend={vi.fn(async () => {})} quoteContent={{ messageId: 'msg-0', senderName: '林知夏', content: LONG }} onQuoteConsumed={onQuoteConsumed} />
      </LocalizationProvider>,
    )
    const find = (text: string) => [...host!.querySelectorAll<HTMLElement>('div')].filter((el) => el.textContent === text).at(-1) ?? null
    await until('the quote preview rendered', () => find(LONG) !== null)
    const excerpt = find(LONG)!
    const title = find('林知夏')!
    expect(tier(title), 'the preview title').toEqual(COMPACT)
    expect(tier(excerpt), 'the preview excerpt').toEqual(COMPACT)
    expect(excerpt.scrollWidth, 'the long excerpt was not cut: the ellipsis is untested').toBeGreaterThan(excerpt.clientWidth)
    expect(getComputedStyle(excerpt).textOverflow).toBe('ellipsis')
    expect(Math.round(excerpt.parentElement!.getBoundingClientRect().width), 'the preview outgrew its 240 cap').toBeLessThanOrEqual(240)
    await page.getByRole('button', { name: i18n.t('composer.cancelQuote', { ns: 'messaging' }) }).click()
    expect(onQuoteConsumed).toHaveBeenCalledTimes(1)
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
