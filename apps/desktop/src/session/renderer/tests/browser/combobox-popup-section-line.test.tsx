/**
 * The / menu's rows were drawn over each other after a filter put another command first.
 *
 * The section title used to be drawn inside the first item of its section, so that item was taller only while it was
 * first, while the list remembers each item's measured height by item id. The rows under a newly first item were placed
 * with its old, shorter height and overlapped it until it was measured again. The reading is taken in the same commit as
 * the reorder, before any resize observation can correct it: that is the frame that was drawn wrong.
 */
import { ComboboxPopup, type ComboboxPopupItem } from '@gugu/session-ui/react/primitives'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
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

const command = (id: string): ComboboxPopupItem => ({ id, label: `/${id}`, description: `What ${id} does`, section: 'Commands' })

/** Option rows in screen order, as [top, bottom]. */
function rowSpans(): [number, number][] {
  return [...document.querySelectorAll('[role="option"]')]
    .map((option) => option.getBoundingClientRect())
    .map((rect): [number, number] => [rect.top, rect.bottom])
    .sort((a, b) => a[0] - b[0])
}

it('rows do not overlap in the frame a filter puts another item first', async () => {
  container = document.createElement('div')
  container.className = 'emlight gugu-skin bg-background'
  document.body.appendChild(container)
  const r = (root = createRoot(container))
  const rect = new DOMRect(100, 600, 10, 20)
  const render = (items: ComboboxPopupItem[]) => r.render(<ComboboxPopup items={items} anchorRect={rect} onSelect={() => {}} stacked />)

  act(() => render([command('alpha'), command('beta'), command('gamma')]))
  await until('every row is on screen and measured', () => {
    const spans = rowSpans()
    return spans.length === 3 && spans.every(([top], i) => i === 0 || top >= spans[i - 1]![1] - 1)
  })

  act(() => render([command('beta'), command('gamma'), command('alpha')]))
  const spans = rowSpans()
  expect(spans).toHaveLength(3)
  for (let i = 1; i < spans.length; i++) expect(spans[i]![0]).toBeGreaterThanOrEqual(spans[i - 1]![1] - 1)
})
