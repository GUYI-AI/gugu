/**
 * The `/` menu keys its rows by command name. An agent that reports one name twice (agy can list the same skill from
 * two places) gave two rows one React key: as the list was filtered, rows of the earlier list stayed drawn over the
 * new one, the owner's "stacked" menu with a second `/grill-with-docs`.
 */
import { ComboboxPopup, type ComboboxPopupItem } from '@gugu/session-ui/react/primitives'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { advertisedCommandItems, filterSlashCommands } from '@renderer/features/sessions/acp/slash-command-matching'
import '@renderer/index.css'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(() => {
  root?.unmount()
  container?.remove()
  root = null
  container = null
})

const names = ['advanced-evaluation', 'theme-factory', 'anydesign', 'grill-with-docs', 'agent-development', 'langsmith-fetch', 'grill-with-docs', 'brand-guidelines']
const reported = names.map(name => ({ name, description: `This skill should be used with ${name} when the user asks to work with it.` }))

const rows = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
  .map(row => ({ label: row.querySelector('span')?.textContent ?? row.textContent ?? '', top: Math.round(row.getBoundingClientRect().top) }))

it('offers each command once, in rows that never overlap while the query narrows', async () => {
  container = document.createElement('div')
  container.className = 'emlight gugu-skin bg-background'
  document.body.appendChild(container)
  root = createRoot(container)
  const r = root
  const items = advertisedCommandItems(reported)
  const render = (query: string) => r.render(
    <ComboboxPopup
      items={filterSlashCommands(items, query).map((command): ComboboxPopupItem => ({ id: command.id, label: `/${command.name}`, description: command.description }))}
      anchorRect={new DOMRect(100, 600, 10, 20)}
      stacked
      onSelect={() => {}}
    />,
  )
  for (const query of ['', 't', 'th']) {
    act(() => render(query))
    const expected = new Set(filterSlashCommands(items, query).map(command => command.name)).size
    await until(`the list for "/${query}" is on screen`, () => rows().length > 0)
    const drawn = rows()
    expect(drawn.map(row => row.label).filter((label, i, all) => all.indexOf(label) !== i), `"/${query}" repeats a row`).toEqual([])
    expect(drawn.length, `"/${query}" rows`).toBe(expected)
    const tops = drawn.map(row => row.top)
    expect(new Set(tops).size, `"/${query}" rows drawn on one another`).toBe(tops.length)
  }
})
