/**
 * On a phone the @ list opened under the keyboard: only its first row showed above it.
 *
 * In the app the keyboard never resizes the WebView (@@@keyboard-told-to-page); the page ends `--phone-keyboard-inset`
 * above the window's bottom. The popup measured the space below its anchor against the window, so a composer sitting
 * right on the keyboard had a keyboard's height of "space" below it and the list opened down into it.
 */
import { ComboboxPopup, type ComboboxPopupItem } from '@gugu/session-ui/react/primitives'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@renderer/index.css'

let root: Root | null = null
let container: HTMLDivElement | null = null

// A phone's window: on a short default window a keyboard's height of space below would not reach the 200px the popup
// asks for, and the first case would pass on the old measurement too.
beforeEach(async () => {
  await page.viewport(390, 844)
})

afterEach(() => {
  root?.unmount()
  container?.remove()
  root = null
  container = null
  document.documentElement.style.removeProperty('--phone-keyboard-inset')
})

const person = (id: string): ComboboxPopupItem => ({ id, label: id, description: 'member' })
const people = ['Ann', 'Bo', 'Cy', 'Di', 'Ed', 'Flo'].map(person)

function mount(anchorRect: DOMRect, docked: boolean) {
  container = document.createElement('div')
  container.className = 'emlight gugu-skin bg-background'
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root!.render(<ComboboxPopup items={people} anchorRect={anchorRect} docked={docked} onSelect={() => {}} />))
}

const listbox = () => document.querySelector<HTMLElement>('[role="listbox"]')!

it('opens above an anchor that sits on the native keyboard', async () => {
  const keyboard = Math.round(innerHeight * 0.4)
  document.documentElement.style.setProperty('--phone-keyboard-inset', `${keyboard}px`)
  // A composer resting on the keyboard: a keyboard's height of window is left below it, all of it covered.
  const composer = new DOMRect(12, innerHeight - keyboard - 88, 300, 88)
  mount(composer, false)
  await until('the list is drawn', () => !!document.querySelector('[role="option"]'))
  expect(listbox().getBoundingClientRect().bottom).toBeLessThanOrEqual(composer.top)
})

it('docked: as wide as its box, right above it, 32px rows, four of them showing, no Enter hint', async () => {
  const composer = new DOMRect(12, innerHeight - 100, 360, 88)
  mount(composer, true)
  await until('the rows are drawn and measured', () => document.querySelectorAll('[role="option"]').length >= 4)
  const box = listbox().getBoundingClientRect()
  expect(box.left).toBe(composer.left)
  expect(box.width).toBe(composer.width)
  expect(box.bottom).toBe(composer.top - 4)
  const rows = [...document.querySelectorAll('[role="option"]')].map((option) => option.getBoundingClientRect().height)
  expect(rows.every((height) => height === 32)).toBe(true)
  // Four rows and the list's 4px padding above and below; the rest scrolls.
  expect(box.height).toBeLessThanOrEqual(4 * 32 + 8 + 2)
  expect(listbox().textContent).not.toContain('↵')
})
