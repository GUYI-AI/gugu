// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { useDesktopContactSearch } from '../../../../apps/desktop/src/components/contacts/ContactsSearchPane'
import { contact, createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

it.each(['Alan', '109601'])('activates a focused contact search row (query=%s) once per key', async (query) => {
  const harness = createReactHarness()
  const open = vi.fn()
  const people = [contact({ display_name: 'Alan', gugu_number: 109591 })]
  const search = { query, onQuery: vi.fn(), people, agents: [], groups: [], onOpenGroup: vi.fn(), onOpenContact: open, onSearchEveryone: open }
  function Results() {
    return useDesktopContactSearch({ ...search, sections: [
      { kind: 'people', key: 'people', title: 'People', people, agents: [], groups: [], count: 1, primary: true },
    ] }).pane
  }
  try {
    await renderWithAppProviders(harness, <Results />, { shellTab: 'contacts', chat: { chats: [] } })
    const row = harness.container.querySelector<HTMLElement>('[data-slot="list-row"][role="button"]')!
    row.focus()
    expect(document.activeElement).toBe(row)
    for (const key of ['Enter', ' ']) {
      open.mockClear()
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      await act(async () => { row.dispatchEvent(event) })
      expect(open).toHaveBeenCalledTimes(1)
      expect(event.defaultPrevented).toBe(true)
    }
  } finally { harness.cleanup() }
})
