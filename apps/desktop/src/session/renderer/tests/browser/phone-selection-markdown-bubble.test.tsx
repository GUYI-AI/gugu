/**
 * A long press on a chat bubble selects from what the product's own `Markdown` drew there (not a hand-written DOM):
 * the pressed word, the whole code block as text, and nothing a reader does not see — a copy button, or the source a
 * drawn diagram keeps in its box.
 */
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { Markdown } from '@/components/markdown/Markdown'
import { buildBubbleStyle } from '@/components/chat/messageBubbleStyle'
import { capturePhoneTextSelection } from '@/components/chat/phoneTextSelectionSource'
import { phoneTextSelectionRichText } from '@/components/chat/phoneTextSelectionRichText'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@gugu/session-shared/markdown.css'
import '@renderer/lib/stores/app-state'

vi.mock('@/lib/files/webImage', async () => {
  const { replica } = await import('@/lib/replica')
  const picture = new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"/>'], { type: 'image/svg+xml' })
  return { webPicture: replica({ name: 'web-picture', scope: 'device', fresh: Infinity,
    read: async (_device: string, url: string) => { if (url.endsWith('/gone.png')) throw new Error('404'); return picture } }) }
})

const TEXT = [
  '# Harbor notes',
  'The **harbor** opens. Use `copy(text)`.',
  '```js\nconst harbor = "open";\nconsole.log(harbor);\n```',
  'Read the [harbor guide](https://example.com/harbor).',
  '3. Bring a notebook\n4. Second',
  '```mermaid\ngraph TD; Quay --> Pier\n```',
].join('\n\n')

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).reverse().forEach(cleanup => cleanup()))

/** A long reply: bold words, a table whose cells wrap on a phone, a list, paragraphs. */
const REPLY = `@reader **港口北边栈桥确实挤了，挤在小渡船边靠边上客的时候。** 你上周那班是不是它，还没问到。

码头边上用同一台 Gate、请三班船轮流停靠，记到的栈桥占用（100% = 一整天；这是 South，只看多少，别和你 Bay 的表直接比）：

| 时段 | 栈桥占用 |
|---|---|
| 栈桥开着，没有船来 | 0.6% |
| 栈桥开着，渡船正在上客 | 30–36% |
| 同上，但入口被别的货箱完全挡住 | 31% |
| 小渡船照样上客，换到「南码头旧桥」边 | 8.3% |

**为什么挤**
- 上客时，闸门每时打开约 12 次，每次打开又让队伍重排约 4 遍，合起来每时重排近 48 次。没有哪一位船员特别慢，是开得太勤。
- 把开门降到每时 6 次，占用约 24%；每时 3 次约 15%。
- 入口被挡住时，你进不去，它也照开。这部分是白忙的。
- 每时 12 次这个规矩早就有，不是这几天新定的。

**怎么办**：先做进不去就不开、每次开门只排一遍，这两样不影响上客。我已把办法交给船长派人做。

**想请你帮忙数一数船**：下次有小渡船正在北桥上客时，走到它的旁边停一分钟，在这里喊一声「在上客」。我只看一下各栈桥的占用，你不用多做事。`

async function bubbleWith(text: string, drawn = (host: HTMLElement) => !!host.querySelector('.gg-md-code pre code span[style*="shiki"]') && !!host.querySelector('.gg-md-mermaid svg')) {
  const host = document.body.appendChild(document.createElement('div'))
  host.style.cssText = 'position:fixed;left:16px;top:16px;width:320px;user-select:none'
  const root = createRoot(host)
  cleanups.push(() => { root.unmount(); host.remove() })
  root.render(<div data-testid="bubble" data-message-bubble="" style={buildBubbleStyle(false, false, false)}><Markdown trust="chat" content={text} hardBreaks /></div>)
  await until('the bubble is drawn: code coloured, diagram drawn', () => drawn(host))
  return host.querySelector<HTMLElement>('[data-testid=bubble]')!
}

function press(bubble: HTMLElement, target: Element) {
  const bounds = target.getBoundingClientRect()
  return phoneTextSelectionRichText(capturePhoneTextSelection(bubble, bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)!)
}

it('selects the pressed word of a paragraph, with the code block whole and no hidden or control text', async () => {
  const bubble = await bubbleWith(TEXT)
  const rich = press(bubble, bubble.querySelector('strong')!)
  expect(rich.text.slice(rich.start, rich.end)).toBe('harbor')
  expect(rich.text).toContain('const harbor = "open";\nconsole.log(harbor);')
  expect(rich.text).toContain('3.\tBring a notebook')
  // A drawn diagram keeps its source in its box, hidden: it is not part of what is read.
  expect(rich.text).not.toContain('Quay --> Pier')
  expect(rich.text).not.toMatch(/Copy|复制/)
  expect(rich.runs.some(run => run.weight >= 600 && rich.text.slice(run.start, run.end) === 'harbor')).toBe(true)
  expect(rich.runs.some(run => run.monospace && rich.text.slice(run.start, run.end).includes('const'))).toBe(true)
})

it('selects the pressed word inside a code block', async () => {
  const bubble = await bubbleWith(TEXT)
  const token = [...bubble.querySelectorAll('.gg-md-code pre code span')].find(span => span.textContent === 'console')
    ?? [...bubble.querySelectorAll('.gg-md-code pre code span')].find(span => /console/.test(span.textContent))!
  const rich = press(bubble, token)
  expect(rich.text.slice(rich.start, rich.end)).toMatch(/console/)
  expect(rich.text).toContain('const harbor = "open";\nconsole.log(harbor);')
})

it('says where each paragraph, table row and list item stands in the bubble', async () => {
  const bubble = await bubbleWith(REPLY, host => host.querySelectorAll('li').length === 4)
  document.documentElement.dataset.phoneRoot = ''
  cleanups.push(() => { delete document.documentElement.dataset.phoneRoot })
  bubble.parentElement!.style.width = '240px'
  const md = bubble.querySelector('.gg-md')!
  const origin = md.getBoundingClientRect()
  const rich = press(bubble, md.querySelector(':scope > p:last-of-type strong')!)
  const at = (text: string) => rich.paragraphs.find(paragraph => rich.text.slice(paragraph.start, paragraph.end).replace('•\t', '').startsWith(text.trim().slice(0, 6)))!
  const rows = [...md.querySelectorAll('tr')]
  expect(rows).toHaveLength(5)
  expect(rows.some(row => row.getBoundingClientRect().height > 50)).toBe(true)
  for (const row of rows) {
    const [first, second] = [...row.cells]
    const paragraph = at(first.textContent!)
    expect(rich.text.slice(paragraph.start, paragraph.end)).toBe(`${first.textContent}\t${second.textContent}`)
    expect(paragraph.top).toBeCloseTo(row.getBoundingClientRect().top + Number.parseFloat(getComputedStyle(first).paddingTop) - origin.top, 0)
    expect(paragraph.tabs).toEqual([expect.closeTo(second.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(second).paddingLeft) - origin.left, 1)])
  }
  for (const block of md.querySelectorAll(':scope > p, li')) {
    const paragraph = at(block.textContent!)
    expect(paragraph.top).toBeCloseTo(block.getBoundingClientRect().top - origin.top, 0)
    expect(paragraph.indent).toBeCloseTo(block.getBoundingClientRect().left - origin.left, 1)
  }
})

it('says where a code block scrolled out of the chat stands, in a row that skips what is off screen', async () => {
  const bubble = await bubbleWith([...Array.from({ length: 60 }, (_, i) => `Quay ${i} opens.`), '```js\nconst harbor = "open";\nconsole.log(harbor);\n```', 'Last words.'].join('\n\n'),
    host => !!host.querySelector('.gg-md-code pre code span[style*="shiki"]'))
  bubble.parentElement!.style.cssText += ';height:200px;overflow-y:auto'
  bubble.style.contentVisibility = 'auto'
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  const rich = press(bubble, bubble.querySelector('p')!)
  const top = (text: string) => rich.paragraphs.find(paragraph => rich.text.slice(paragraph.start, paragraph.end).startsWith(text))!.top
  const pre = bubble.querySelector('pre')!
  const code = pre.getBoundingClientRect().top + Number.parseFloat(getComputedStyle(pre).paddingTop) - bubble.querySelector('.gg-md')!.getBoundingClientRect().top
  expect(code).toBeGreaterThan(1000)
  expect(top('const harbor')).toBeCloseTo(code, 0)
  expect(top('Last words')).toBeCloseTo([...bubble.querySelectorAll('p')].at(-1)!.getBoundingClientRect().top - bubble.querySelector('.gg-md')!.getBoundingClientRect().top, 0)
})

/**
 * The native page looks up the paragraph at the pressed word's start. That is never the break between two paragraphs or
 * the text's end: the word is one with more than white space in it, and all such text belongs to a paragraph.
 */
it.each([
  ['paragraphs, an empty line in code, a table and a list', 'Quay one.\n\n港口北边\n\n```js\nconst harbor = 1;\n\n\nopen(harbor);\n```\n\n| a | b |\n|---|---|\n| 1 | |\n\n- one\n- 二\n\nLast words. 🚢\n\n'],
  ['only emoji', '🚢🚢 🏝️'],
])('starts the selection inside a paragraph wherever the bubble is pressed: %s', async (_, text) => {
  const bubble = await bubbleWith(text, host => !!host.querySelector('.gg-md')?.textContent)
  const { left, top, right, bottom } = bubble.getBoundingClientRect()
  const pressed = new Set<string>()
  for (let y = top + 1; y < bottom; y += 7) for (const x of [left + 1, (left + right) / 2]) {
    const rich = phoneTextSelectionRichText(capturePhoneTextSelection(bubble, x, y)!)
    expect(rich.paragraphs.filter(paragraph => paragraph.start <= rich.start && rich.start < paragraph.end), `${x},${y}`).not.toHaveLength(0)
    pressed.add(rich.text.slice(rich.start, rich.end))
  }
  expect(pressed.size).toBeGreaterThan(text.includes('Quay') ? 5 : 0)
})

it.each([['harbor', 'ready'], ['gone', 'failed']])('offers no selection for a message that is only a picture: %s, %s', async (name, state) => {
  const bubble = await bubbleWith(`![harbor](https://pics.example.org/${name}.png)`, host => !!host.querySelector(`[data-picture=${state}]`))
  const bounds = bubble.getBoundingClientRect()
  expect(capturePhoneTextSelection(bubble, bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)).toBeNull()
})
