import { ComboboxPopup } from '@gugu/session-ui/react/primitives'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@renderer/index.css'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(() => {
  root?.unmount()
  container?.remove()
  root = null
  container = null
})

it.each([700, 1200])('a list opened by the right edge of a %ipx window ends 8px inside it', async (width) => {
  await page.viewport(width, 700)
  container = document.createElement('div')
  container.className = 'emlight gugu-skin bg-background'
  document.body.appendChild(container)
  const r = (root = createRoot(container))
  const caret = new DOMRect(width - 60, 600, 10, 20)

  act(() => r.render(<ComboboxPopup items={[{ id: 'compact', label: '/compact' }]} anchorRect={caret} onSelect={() => {}} />))
  await until('the list is drawn', () => !!document.querySelector('[role="listbox"]'))

  expect(document.querySelector('[role="listbox"]')!.getBoundingClientRect().right).toBe(width - 8)
})
