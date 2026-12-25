import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { PhoneViewportContext } from '@/mobile/usePhoneViewport'
import { dismissCommentLine, openCommentLine, SelectionLineLayer } from '@renderer/features/sessions/annotations/selection-line'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@/styles/tokens.css'

// The phone's keyboard does not resize the page: the shell shortens itself to where the keyboard begins. The comment box
// raises that keyboard with its own input, so it must end up above it, wherever the words it is about have moved to.
const KEYBOARD = 300
let host: HTMLDivElement, root: Root, stream: HTMLDivElement, words: HTMLDivElement

const render = (keyboard: number) => act(async () => root.render(
  <PhoneViewportContext.Provider value={{ viewportHeight: innerHeight - keyboard, viewportOffsetTop: 0, inputFocused: keyboard > 0, keyboardVisible: keyboard > 0 }}>
    <SelectionLineLayer />
  </PhoneViewportContext.Provider>,
))
const box = () => document.querySelector<HTMLElement>('[data-selection-line]')!.getBoundingClientRect()
const open = (at: Element | DOMRect) => act(async () => openCommentLine({ kind: 'chat', chatId: crypto.randomUUID() }, at, stream,
  { kind: 'file', file: { name: 'a.txt', target: '/a.txt' }, places: [], text: 'harbor' }))

beforeEach(async () => {
  host = document.createElement('div')
  stream = document.createElement('div')
  words = document.createElement('div')
  stream.tabIndex = -1
  Object.assign(stream.style, { position: 'fixed', inset: '0' })
  Object.assign(words.style, { position: 'fixed', left: '20px', width: '300px', height: '40px', top: `${innerHeight - 100}px` })
  stream.append(words)
  document.body.append(host, stream)
  root = createRoot(host)
  await render(0)
})
afterEach(async () => {
  // Open lines outlive the layer that draws them; the next case must find only its own.
  await act(async () => dismissCommentLine(stream))
  await act(async () => root.unmount())
  host.remove()
  stream.remove()
})

it('follows the words up when the keyboard it raises moves them', async () => {
  await open(words)
  expect(box().top).toBeCloseTo(innerHeight - 148, 0)
  words.style.top = `${innerHeight - 100 - KEYBOARD}px`
  await render(KEYBOARD)
  await until('the box follows the words', () => Math.abs(box().top - (innerHeight - 148 - KEYBOARD)) < 1)
})

it('follows the words when a list scrolls them after the keyboard is up', async () => {
  const list = document.createElement('div'), content = document.createElement('div')
  Object.assign(list.style, { position: 'fixed', inset: '0', overflow: 'auto' })
  Object.assign(content.style, { position: 'relative', height: `${innerHeight * 2}px` })
  words.style.position = 'absolute'
  content.append(words)
  list.append(content)
  stream.append(list)
  await open(words)
  await render(KEYBOARD)
  await until('the box clears the keyboard', () => Math.abs(box().top - (innerHeight - KEYBOARD - 48)) < 1)
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  list.scrollTop = KEYBOARD
  await until('the box follows the words', () => Math.abs(box().top - (innerHeight - 148 - KEYBOARD)) < 1)
})

it('stays above the keyboard when it only knows where the words were', async () => {
  await open(words.getBoundingClientRect())
  await render(KEYBOARD)
  await until('the box clears the keyboard', () => box().bottom <= innerHeight - KEYBOARD)
})
