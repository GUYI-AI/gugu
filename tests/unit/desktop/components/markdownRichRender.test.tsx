// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as markdown from '@gugu/session-chat-ui/markdown-html'
import { message } from '../../../support/testHarness'
import { Markdown } from '../../../../apps/desktop/src/components/markdown/Markdown'

vi.mock('@/platform', () => ({ platform: { kind: 'web' } }))
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// jsdom lays nothing out: each observed element is told it is near (or not) by the test, as the browser would.
const observed: { observer: object; notify: (near: boolean) => void }[] = []
class FakeIntersectionObserver {
  constructor(private readonly callback: IntersectionObserverCallback) {}
  observe(element: Element) {
    observed.push({ observer: this, notify: (near) => this.callback([{ isIntersecting: near, target: element } as IntersectionObserverEntry], this as unknown as IntersectionObserver) })
  }
  disconnect() {
    observed.splice(0, observed.length, ...observed.filter((entry) => entry.observer !== this))
  }
}
vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)

async function bringNear(near: boolean) {
  await act(async () => { for (const entry of [...observed]) entry.notify(near) })
}

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  observed.length = 0
  container = document.createElement('div')
  container.style.color = 'rgb(1, 2, 3)'
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

async function draw(content: string, row?: ReturnType<typeof message>) {
  await act(async () => {
    root.render(createElement(Markdown, { trust: 'chat', content, message: row }))
  })
  // Figures are drawn once the shared caches are loaded (a dynamic import, the first time).
  for (let i = 0; i < 100 && container.querySelector('[data-gg-figure="html-render"]:not(:has(.gg-md-html-render__expand))'); i += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
  }
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
}

describe('chat markdown rich rendering', () => {
  it('reuses a message on remount and invalidates its HTML for changed text, mention or layout', async () => {
    const row = message({ content: '[@Lin](#ggm-first)' })
    const parse = vi.spyOn(markdown, 'documentToHtml')
    const show = async (key: string, props: Partial<Parameters<typeof Markdown>[0]> = {}) =>
      act(async () => { root.render(createElement(Markdown, {
        key, message: row, trust: 'chat', content: row.content ?? '', mentionMarker: '#ggm-first', ...props,
      })) })
    try {
      await show('first')
      const original = container.querySelector('[data-mention]')
      expect(original?.textContent).toBe('@Lin')
      await show('return')
      expect(container.querySelector('[data-mention]')?.textContent).toBe('@Lin')
      expect(container.querySelector('[data-mention]')).not.toBe(original)
      expect(parse).toHaveBeenCalledTimes(1)
      await show('different-marker', { mentionMarker: '#ggm-second' })
      expect(container.querySelector('[data-mention]')).toBeNull()
      expect(container.textContent).toBe('@Lin')
      await show('edited', { content: 'first\nsecond', hardBreaks: true })
      expect(container.querySelector('br')).not.toBeNull()
      await show('compact', { content: 'first\nsecond', hardBreaks: false })
      expect(container.querySelector('br')).toBeNull()
      await show('different-message', { message: { ...row }, content: 'first\nsecond', hardBreaks: false })
      expect(parse).toHaveBeenCalledTimes(5)
    } finally { parse.mockRestore() }
  })

  it('draws a complete ```html-render fence as a sandboxed, themed page', async () => {
    await draw('```html-render\n<div id="chart">bars</div>\n```')
    await bringNear(true)
    const frame = container.querySelector('iframe')
    expect(frame?.getAttribute('sandbox')).toBe('allow-scripts')
    const doc = frame?.getAttribute('srcdoc') ?? ''
    expect(doc).toContain('Content-Security-Policy')
    expect(doc).toContain('--fg:rgb(1, 2, 3)')
    expect(doc).toContain('<div id="chart">bars</div>')
  })

  it('keeps the mounted page when only a reaction changes', async () => {
    const { wishReaction } = await import('@/lib/outbox/kinds/reaction')
    const content = '~~~html-render\n<div>interactive</div>\n~~~'
    const row = message({ content })
    await draw(content, row)
    await bringNear(true)
    const frame = container.querySelector('iframe')
    expect(frame?.isConnected).toBe(true)
    const reacted = wishReaction(row.id, '👍', [row]).apply(row)
    expect(reacted).not.toBe(row)
    await draw(content, reacted)
    expect(frame?.isConnected).toBe(true)
    expect(container.querySelector('iframe')).toBe(frame)
  })

  it('mounts the page only near the viewport, and keeps the box at its declared height while it is away', async () => {
    await draw('before\n\n```html-render height=320\n<div>bars</div>\n```\n\nafter')
    const box = container.querySelector<HTMLElement>('.gg-md-html-render')
    expect(box?.dataset.height).toBe('320')
    expect(container.querySelector('iframe')).toBeNull()
    await bringNear(true)
    expect(container.querySelector('iframe')?.getAttribute('height')).toBe('320')
    await bringNear(false)
    expect(container.querySelector('iframe')).toBeNull()
    expect(box?.dataset.height).toBe('320')
    expect(container.textContent).toContain('before')
    expect(container.textContent).toContain('after')
  })

  it('gives a chat code block its copy button, as a document has', async () => {
    await draw('```ts\nconst copied = 1\n```')
    expect(container.querySelector('.gg-md-code > .gg-md-code-head > button[data-gg-copy][aria-label]')).not.toBeNull()
  })

  it('keeps an ```html fence as code', async () => {
    await draw('```html\n<div>sample</div>\n```')
    expect(container.querySelector('iframe')).toBeNull()
  })

  it('leads a public web link with its site icon and asks nothing for a private address', async () => {
    await draw('[docs](https://example.org/a) and [box](http://192.168.1.2/x)')
    const icons = [...container.querySelectorAll('.gg-md-link-icon img')].map((img) => img.getAttribute('src'))
    expect(icons).toEqual(['https://example.org/favicon.ico'])
    expect(container.querySelectorAll('.gg-md-link-icon')).toHaveLength(2)
  })

})
