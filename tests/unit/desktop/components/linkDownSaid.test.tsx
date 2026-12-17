// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AddFriendSearch } from '../../../../apps/desktop/src/components/AddFriendSearch'
import { ContactsSectionNav } from '../../../../apps/desktop/src/components/contacts/ContactsDeviceSections'
import { useContactsSections } from '../../../../apps/desktop/src/components/contacts/contactsSections'
import { NewFriendsPanel } from '../../../../apps/desktop/src/components/NewFriendsPanel'
import { NotConnected } from '../../../../apps/desktop/src/components/connection/LinkDown'
import { followConnection } from '../../../../apps/desktop/src/lib/connection'
import { link } from '../../../../apps/desktop/src/lib/connection/link'
import { contactsService } from '../../../../apps/desktop/src/lib/contacts'
import { freshLink } from '../../../support/freshLink'
import { contact, createReactHarness, renderWithAppProviders, typeInto, waitForCondition } from '../../../support/testHarness'

/** The document's real connection says whether the link is down; the words at my name and in the place of what cannot be read follow it. */
vi.mock('../../../../apps/desktop/src/lib/supabase', async () => {
  const { RealtimeClient } = await import('@supabase/supabase-js')
  return { getCurrentAuthUserId: () => 'owner-1', dataClient: { realtime: new RealtimeClient('wss://backend.test/realtime/v1', { params: { apikey: 'anon' } }) } }
})
vi.mock('../../../../apps/desktop/src/lib/imRepository', async (original) => ({ ...await original<object>(), openedImRepository: async () => ({ putIdentities: async () => undefined }) }))

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { freshLink(); followConnection(); harness = createReactHarness() })
afterEach(() => { harness.cleanup(); freshLink(); vi.restoreAllMocks() })

const at = (id: string) => harness.container.querySelector(`[role="status"][data-testid="${id}"]`)
const network = (event: 'online' | 'offline') => act(async () => { window.dispatchEvent(new Event(event)) })
async function searchBob() {
  await renderWithAppProviders(harness, <><NotConnected /><AddFriendSearch onBack={vi.fn()} /></>, { contacts: { contacts: [], sentRequests: [] } })
  const input = harness.container.querySelector('input')!
  await typeInto(input, 'Bob')
  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
}

it('down: said once by my name, and the place of the results says what it waits for; up: both go and it is read', async () => {
  const search = vi.spyOn(contactsService, 'searchUsers').mockImplementation(async () => {
    if (link.state() === 'down') throw new Error('egress connect: backend.test')
    return [contact({ id: 'bob', display_name: 'Bob' })]
  })
  await network('offline')
  await searchBob()
  await waitForCondition(() => at('awaiting-network') !== null, 'the place should say it waits for the network')
  expect(at('link-down')).not.toBeNull()
  expect(harness.container.querySelector('[data-testid="friend-search-empty"]')).toBeNull()
  expect(search).toHaveBeenCalledTimes(1) // asked for, so sent; its failure is the network's, and not shown
  expect(harness.container.textContent).not.toContain('egress')
  await network('online')
  await waitForCondition(() => harness.container.querySelector('[data-testid="friend-search-add"]') !== null, 'the results should be read')
  expect(search).toHaveBeenCalledTimes(2)
  expect([at('link-down'), at('awaiting-network')]).toEqual([null, null])
})

it('not known whether the link is there: neither is said, what loads looks like loading', async () => {
  vi.spyOn(contactsService, 'searchUsers').mockReturnValue(new Promise(() => {}))
  link.socketOpened()
  link.socketEnded(true, link.proofs())
  expect(link.state()).toBe('unknown')
  await searchBob()
  await waitForCondition(() => harness.container.querySelector('[data-testid="friend-search-pending"]') !== null, 'loading should be drawn')
  expect([at('link-down'), at('awaiting-network')]).toEqual([null, null])
})

/** Down long enough to be shown so (@@@shown-down). */
async function downShown() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await network('offline')
  await act(async () => { vi.advanceTimersByTime(2_000) })
  vi.useRealTimers()
}

it('「新的请求」 on the phone, not read and no link: the list says what it waits for, not that there is no request', async () => {
  await downShown()
  await renderWithAppProviders(harness, <NewFriendsPanel onBack={vi.fn()} />, { contacts: { requestsStatus: 'loading' } })
  expect(harness.container.querySelectorAll('[data-testid="new-requests"] [data-testid="awaiting-network"]')).toHaveLength(1)
  expect(harness.container.textContent).not.toContain('没有新的请求')
  await network('online')
  await renderWithAppProviders(harness, <NewFriendsPanel onBack={vi.fn()} />, { contacts: { requestsStatus: 'ready' } })
  expect(harness.container.textContent).toContain('没有新的请求')
})

it('how many contacts: no number while they are not known, the number of those held, 0 only once read', async () => {
  const none: never[] = []
  const people = [contact({ id: 'bob', display_name: 'Bob' })]
  function Sections({ people }: { people: ReturnType<typeof contact>[] }) {
    return <ContactsSectionNav sections={useContactsSections(none, people, none, 'me')} selectedKey={null} onSelect={vi.fn()} requests={{ count: 0, active: false, disabled: false, onSelect: vi.fn() }} />
  }
  const said = () => harness.container.querySelector('[data-section-key="people"]')!.textContent
  for (const [status, held, words] of [['loading', none, '个人'], ['error', none, '个人'], ['error', people, '个人1'], ['ready', none, '个人0']] as const) {
    await renderWithAppProviders(harness, <Sections people={held as never} />, { contacts: { contactsStatus: status } })
    expect(said(), `${status}, ${held.length} held`).toBe(words)
  }
})
