// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Markdown } from '@/components/markdown/Markdown'
import { FileTextContent } from '@/components/preview/FileTextContent'
import { fileTextRange, sourceLineRange } from '@/components/preview/file-text-range'
import { selectedTextQuote, selectionCite, selectionPosition } from '@/components/preview/quote-preview-file'
import { i18n } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import { readFileSync } from 'node:fs'
import { until } from '../../../support/awaitCondition'

const copy = vi.hoisted(() => vi.fn(async (_text: string) => {}))
vi.mock('@/lib/copyTextWithFeedback', () => ({ copyTextWithFeedback: copy }))
vi.mock('@/platform', () => ({ platform: { kind: 'web' } }))
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement, root: Root
beforeEach(() => {
  copy.mockClear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.getSelection()?.removeAllRanges()
  host.remove()
})

const file = { name: 'notes.txt', target: '/home/me/notes.txt' }
/** A chat's text preview on a phone (no annotation editor): Copy only. */
const selectable = (cite = vi.fn()) => ({ conversation: { kind: 'chat' as const, chatId: 'group-1' }, file, cite, sends: false })

async function markdown(content: string) {
  await act(async () => root.render(createElement(Markdown, { content, trust: 'chat', hardBreaks: true, sourceLines: true })))
}

describe('file source ranges', () => {
  it('identifies the second occurrence of a repeated quote by its parsed source location', async () => {
    const content = '# Heading\n\nRepeated **words**\n\nRepeated **words**'
    await markdown(content)
    const words = [...host.querySelectorAll('span[data-file-source-start]')].filter(span => span.textContent === 'words' && span.firstChild?.nodeType === Node.TEXT_NODE)
    expect(words).toHaveLength(2)
    const range = document.createRange()
    range.selectNodeContents(words[1])
    expect(fileTextRange(host, range, content, 'markdown')).toEqual({ startLine: 5, endLine: 5, text: 'words' })
  })

  it('preserves the original line after hard-break splitting and inline formatting', async () => {
    const content = '# Heading\n\nFirst line\nSecond **bold** line\nThird line'
    await markdown(content)
    const spans = [...host.querySelectorAll<HTMLSpanElement>('span[data-file-source-start]')]
    const second = spans.find(span => span.textContent === 'Second ')!
    const third = spans.find(span => span.textContent === 'Third line')!
    expect(second).toBeDefined()
    expect(third).toBeDefined()
    const range = document.createRange()
    range.setStart(second.firstChild!, 0)
    range.setEnd(third.firstChild!, 5)
    expect(fileTextRange(host, range, content, 'markdown')).toMatchObject({ startLine: 4, endLine: 5 })
    expect(fileTextRange(host, range, content, 'markdown')?.text).toContain('Second bold line')
  })

  it('keeps a decoded newline entity on its physical source line', async () => {
    const content = 'first&#10;still first\r\nsecond'
    await markdown(content)
    const spans = [...host.querySelectorAll('span[data-file-source-start]')]
    const first = spans.find(span => span.textContent === 'still first')!
    expect(first).toBeDefined()
    const second = spans.find(span => span.textContent === 'second')!
    const range = document.createRange()
    range.selectNodeContents(first)
    expect(fileTextRange(host, range, content, 'markdown')).toEqual({ startLine: 1, endLine: 1, text: 'still first' })
    range.selectNodeContents(second)
    expect(fileTextRange(host, range, content, 'markdown')).toEqual({ startLine: 2, endLine: 2, text: 'second' })
  })

  it('does not count the newlines around a loose list item\'s paragraph as source lines', async () => {
    const content = 'x\n\n- first item text\n\n  ![pic](a.png)\n- next'
    await markdown(content)
    const words = [...host.querySelectorAll('span[data-file-source-start]')].find(span => span.textContent === 'first item text')!
    const item = words.closest('li')!
    const after = [...item.childNodes].filter(node => node.nodeType === Node.TEXT_NODE)[1] as Text
    expect(after.data).toBe('\n')
    const range = document.createRange()
    range.setStart(words.firstChild!, 0)
    range.setEnd(after, after.length)
    expect(fileTextRange(host, range, content, 'markdown')).toMatchObject({ startLine: 3, endLine: 3 })
  })

  it('excludes the untouched next line at an end boundary and keeps code text without line numbers', async () => {
    const content = 'one\r\ntwo\r\nthree'
    await act(async () => root.render(createElement(FileTextContent, { content, kind: 'text', selectable: selectable() })))
    const first = host.querySelector('[data-file-line="1"]')!
    const third = host.querySelector('[data-file-line="3"]')!
    const range = document.createRange()
    range.setStart(first.firstChild!, 1)
    range.setEnd(third.firstChild!, 0)
    expect(fileTextRange(host, range, content, 'text')).toEqual({ startLine: 1, endLine: 2, text: 'one\ntwo' })
    expect(sourceLineRange(content, 3, 1)).toEqual({ startLine: 1, endLine: 3, text: 'one\ntwo\nthree' })
  })

  it('says a formula once, as its TeX, not its TeX and its glyphs both', async () => {
    const content = '上确界 $\\sup a_n$ 就是极限。\n\n$$L-\\varepsilon$$'
    await markdown(content)
    expect(host.querySelector('.katex')).not.toBeNull()
    const range = document.createRange()
    range.selectNodeContents(host.querySelector('p')!)
    expect(fileTextRange(host, range, content, 'markdown')).toEqual({ startLine: 1, endLine: 1, text: '上确界 $\\sup a_n$ 就是极限。' })
    range.selectNodeContents(host)
    expect(fileTextRange(host, range, content, 'markdown')?.text).toBe('上确界 $\\sup a_n$ 就是极限。\n$$L-\\varepsilon$$')
  })

  it('rejects a selection extending into another file', () => {
    host.innerHTML = '<span data-file-source-start="1">one</span>'
    const elsewhere = document.createTextNode('other file')
    document.body.append(elsewhere)
    const range = document.createRange()
    range.setStart(host.firstChild!.firstChild!, 0)
    range.setEnd(elsewhere, 3)
    expect(fileTextRange(host, range, 'one', 'markdown')).toBeNull()
    elsewhere.remove()
  })

  it('maps a selected line inside a rendered Markdown code fence', async () => {
    const content = '# Heading\n\n```ts\nconst one = 1;\nconst two = 2;\n```'
    await markdown(content)
    // Colouring the code splits a line into one span per token, some time after the first paint.
    const tokens = () => [...host.querySelectorAll('pre code span')]
    await until('the code is coloured', () => tokens().some(token => token.textContent?.trim() === 'two'))
    const two = tokens().findIndex(token => token.textContent?.trim() === 'two')
    const range = document.createRange()
    range.setStart(tokens()[two - 1]!.firstChild!, 0)
    range.setEnd(tokens()[two]!.firstChild!, ' two'.length)
    expect(fileTextRange(host, range, content, 'markdown')).toEqual({ startLine: 5, endLine: 5, text: 'const two' })
  })
})

it('copies each selected range on its own, as many times as asked', async () => {
  const onCite = vi.fn()
  await act(async () => root.render(createElement(FileTextContent, { content: 'first\nsecond\nthird', kind: 'text', selectable: selectable(onCite) })))
  for (const line of [2, 3]) {
    const span = host.querySelector(`[data-file-line="${line}"]`)!
    const range = document.createRange()
    range.selectNodeContents(span)
    await act(async () => {
      document.getSelection()?.removeAllRanges()
      document.getSelection()?.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
    })
    await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)) })
    const buttons = document.querySelectorAll<HTMLButtonElement>('.gugu-selection-menu button')
    expect([...buttons].map(button => button.dataset.fileSelectionAction)).toEqual(['copy', 'cite'])
    expect(document.querySelector('.gugu-selection-menu input')).toBeNull()
    await act(async () => buttons[0].click())
    expect(copy).toHaveBeenLastCalledWith(line === 2 ? 'second' : 'third')
    expect(document.querySelector('.gugu-selection-menu')).toBeNull()
  }
  expect(copy).toHaveBeenCalledTimes(2)
  expect(onCite).not.toHaveBeenCalled()
})

it('copies a code gutter range, including the empty final source line', async () => {
  const onCite = vi.fn()
  await act(async () => root.render(createElement(FileTextContent, { content: 'one\n', kind: 'text', selectable: selectable(onCite) })))
  const gutter = host.querySelectorAll<HTMLButtonElement>('.gg-file-line-number')
  await act(async () => gutter[0].click())
  await act(async () => gutter[1].dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })))
  await act(async () => {
    document.dispatchEvent(new Event('selectionchange'))
    await new Promise(resolve => requestAnimationFrame(resolve))
  })
  await act(async () => document.querySelector<HTMLButtonElement>('.gugu-selection-menu [data-file-selection-action="copy"]')!.click())
  expect(copy).toHaveBeenCalledWith('one\n')
  expect(onCite).not.toHaveBeenCalled()
})

it('waits for the pointer to settle before offering to copy a native selection', async () => {
  await act(async () => root.render(createElement(FileTextContent, { content: 'one\ntwo', kind: 'text', selectable: selectable() })))
  const line = host.querySelector('[data-file-line="2"]')!
  const range = document.createRange()
  range.selectNodeContents(line)
  await act(async () => {
    line.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
    document.getSelection()?.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    await new Promise(resolve => requestAnimationFrame(resolve))
  })
  expect(document.querySelector('.gugu-selection-menu')).toBeNull()

  await act(async () => {
    document.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }))
    await new Promise(resolve => requestAnimationFrame(resolve))
  })
  const copyButton = document.querySelector<HTMLButtonElement>('.gugu-selection-menu [data-file-selection-action="copy"]')
  expect(copyButton).not.toBeNull()
  await act(async () => copyButton!.click())
  expect(copy).toHaveBeenCalledWith('two')
})

it('drops the selection menu when the native range moves outside the preview', async () => {
  await act(async () => root.render(createElement(FileTextContent, { content: 'one', kind: 'text', selectable: selectable() })))
  const range = document.createRange()
  range.selectNodeContents(host.querySelector('[data-file-line="1"]')!)
  await act(async () => {
    document.getSelection()?.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    await new Promise(resolve => requestAnimationFrame(resolve))
  })
  expect(document.querySelector('.gugu-selection-menu')).not.toBeNull()

  const elsewhere = document.createElement('p')
  elsewhere.textContent = 'outside'
  document.body.append(elsewhere)
  try {
    range.selectNodeContents(elsewhere)
    await act(async () => {
      document.getSelection()?.removeAllRanges()
      document.getSelection()?.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
      await new Promise(resolve => requestAnimationFrame(resolve))
    })
    expect(document.querySelector('.gugu-selection-menu')).toBeNull()
  } finally {
    elsewhere.remove()
  }
})

it('says a place and quotes code as the Files App does, word for word', async () => {
  const app = readFileSync('apps/desktop/preinstalled-apps/workspace/app.js', 'utf8')
  // The App's own strings, in the order its table has them: zh first, then en.
  const [zh, en] = [...app.matchAll(/^ {4}line: '(.+)',\n {4}lines: '(.+)',$/gm)].map(([, line, lines]) => ({ line: line!, lines: lines! }))
  for (const [language, strings] of [['zh-CN', zh!], ['en-US', en!]] as const) {
    await i18n.changeLanguage(language)
    expect(selectionPosition({ text: '', at: { lines: '10' } })).toBe(strings.line.replace('{first}', '10'))
    expect(selectionPosition({ text: '', at: { lines: '10-11' } })).toBe(strings.lines.replace('{first}', '10').replace('{last}', '11'))
  }
  expect(selectedTextQuote({ text: '    x = `a`\n', code: true })).toBe(['> ```', '>     x = `a`', '> ```'].join('\n'))
})

it("a chat file's words picked without places (a JSON view's lines are not the file's) are quoted beside its pill", () => {
  const chatFile = { name: 'cfg.json', target: 'gugu-file://0b6d3a52-5a3e-4b70-9f0e-1d2c3b4a5f71' }
  const cite = selectionCite({ kind: 'chat', chatId: 'group-1' }, chatFile, { places: [], text: '"a": 1', code: true })
  expect(cite.quote).toBe(selectedTextQuote({ text: '"a": 1', code: true }))
  expect(cite.refs).toEqual([{ label: 'cfg.json', link: 'gugu-file://0b6d3a52-5a3e-4b70-9f0e-1d2c3b4a5f71' }])
  expect(cite.draft.startsWith(cite.quote)).toBe(true)
  // The file whole (Quote File): its pill alone.
  expect(selectionCite({ kind: 'chat', chatId: 'group-1' }, chatFile, { places: [] }).quote).toBe('')
})
