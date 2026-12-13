/**
 * A long press on a chat bubble selects from what the product's own `Markdown` drew there (not a hand-written DOM):
 * the pressed word, the whole code block as text, and nothing a reader does not see — a copy button, or the source a
 * drawn diagram keeps in its box.
 */
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
import { Markdown } from '@/components/markdown/Markdown'
import { buildBubbleStyle } from '@/components/chat/messageBubbleStyle'
import { capturePhoneTextSelection } from '@/components/chat/phoneTextSelectionSource'
import { phoneTextSelectionRichText } from '@/components/chat/phoneTextSelectionRichText'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@gugu/session-shared/markdown.css'
import '@renderer/lib/stores/app-state'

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

async function bubbleWith(text: string) {
  const host = document.body.appendChild(document.createElement('div'))
  host.style.cssText = 'position:fixed;left:16px;top:16px;width:320px;user-select:none'
  const root = createRoot(host)
  cleanups.push(() => { root.unmount(); host.remove() })
  root.render(<div data-testid="bubble" style={buildBubbleStyle(false, false, false)}><Markdown trust="chat" content={text} hardBreaks /></div>)
  await until('the bubble is drawn: code coloured, diagram drawn', () =>
    !!host.querySelector('.gg-md-code pre code span[style*="shiki"]') && !!host.querySelector('.gg-md-mermaid svg'))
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
