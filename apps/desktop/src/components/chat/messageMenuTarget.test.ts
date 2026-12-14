// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { dropPressSelection, menuAbout, messageMenuTarget, pressedSelection } from './messageMenuTarget'

// @@@menu-target: one answer, in every message surface, to what a menu is about.
afterEach(() => { document.body.replaceChildren(); document.getSelection()?.removeAllRanges() })

function bubble() {
  const root = document.createElement('div')
  root.innerHTML = 'Before <a href="/Users/me/clip.mp4">clip.mp4</a> after <div data-message-file="row-1"><span>photo.png</span></div>'
  document.body.append(root)
  return { root, link: root.querySelector('a')!, word: root.firstChild!, file: root.querySelector('span')! }
}
const select = (node: Node) => {
  const range = document.createRange()
  range.selectNodeContents(node)
  document.getSelection()!.removeAllRanges()
  document.getSelection()!.addRange(range)
}

it('a link pressed with nothing picked is the link, and the word the press selected in it is dropped', () => {
  const { root, link } = bubble()
  const before = pressedSelection(root)
  select(link) // what macOS does to the word under a right press, after the press began
  const target = messageMenuTarget(link, before)
  expect(target).toEqual({ kind: 'link', link })
  dropPressSelection(root, target!)
  expect(document.getSelection()!.isCollapsed || document.getSelection()!.rangeCount === 0).toBe(true)
})

it('words picked before the press are the words, when the press is on them', () => {
  const { root, word } = bubble()
  select(word)
  const target = messageMenuTarget(root.firstChild!.parentElement, pressedSelection(root))
  expect(target).toMatchObject({ kind: 'selection', text: 'Before ' })
})

it('a link pressed outside the picked words is the link; a file is the file, unless the surface has no file rows', () => {
  const { root, word, link, file } = bubble()
  select(word)
  expect(messageMenuTarget(link, pressedSelection(root))).toEqual({ kind: 'link', link })
  document.getSelection()!.removeAllRanges()
  expect(messageMenuTarget(file, pressedSelection(root))).toEqual({ kind: 'file', file: 'row-1' })
  expect(messageMenuTarget(file, pressedSelection(root), false)).toEqual({ kind: 'message' })
})

it('a selection that runs out of the message is not its menu (the system keeps it)', () => {
  const { root } = bubble()
  const outside = document.createElement('p')
  outside.textContent = 'elsewhere'
  document.body.append(outside)
  const range = document.createRange()
  range.setStart(root.firstChild!, 0)
  range.setEnd(outside.firstChild!, 4)
  document.getSelection()!.addRange(range)
  expect(messageMenuTarget(root, pressedSelection(root))).toBeNull()
})

it('draws a file\'s rows from its bytes, the message\'s when they are gone, and keeps copy-only words on the message', () => {
  const words = { kind: 'selection', text: 'hi', at: null } as const
  expect(menuAbout({ kind: 'file', file: 'row-1' }, 'image', false)).toBe('image')
  expect(menuAbout({ kind: 'file', file: 'row-1' }, undefined, false)).toBe('message')
  expect(menuAbout(words, undefined, false)).toBe('selection')
  expect(menuAbout(words, undefined, true)).toBe('message')
  expect(menuAbout({ kind: 'link', link: document.createElement('a') }, undefined, true)).toBe('link')
})
