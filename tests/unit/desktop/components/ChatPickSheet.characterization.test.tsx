// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { pickSections, type PickItem } from '../../../../apps/desktop/src/lib/pick/pickSections'
import { ChatPickSheet } from '../../../../apps/desktop/src/components/chat/ChatPickSheet'
import { clickElement, createReactHarness, typeInto } from '../../../support/testHarness'

const { mobileShell } = vi.hoisted(() => ({ mobileShell: vi.fn(() => false) }))
vi.mock('../../../../apps/desktop/src/hooks/useMobileShell', () => ({ useMobileShell: mobileShell }))

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  harness = createReactHarness()
  mobileShell.mockReset().mockReturnValue(false)
})
afterEach(() => harness.cleanup())

const item = (id: string, name: string, over: Partial<PickItem> = {}): PickItem => ({ id, name, face: () => null, ...over })
const topics = [item('topic', 'Release notes'), ...['t2', 't3', 't4', 't5'].map(id => item(id, id))].map(topic => ({ ...topic, parentId: 'chat' }))
const chats = (query = '') => pickSections([{ id: 'chats', items: [item('chat', 'Team chat'), ...topics] }], query)
const sheet = () => document.body.querySelector('[data-testid="test-picker"]')!
const action = () => sheet().querySelector<HTMLButtonElement>('[data-testid="test-picker-action"]')

it('discloses topics independently of selection and keeps the topic chip on collapse and search', async () => {
  const onToggle = vi.fn()
  const onMore = vi.fn()
  const props = {
    testId: 'test-picker', title: 'Pick chats', placeholder: 'Find chats', empty: 'No matching chats',
    query: '', onClose: vi.fn(), onQuery: vi.fn(), onToggle, onMore,
    sections: chats(),
    actionLabel: 'Forward', onAction: vi.fn(), selected: new Set<string>(), top: <span>Recent chats</span>,
  }
  await harness.render(<ChatPickSheet {...props} />)
  const disclosure = () => sheet().querySelector<HTMLButtonElement>('[data-pick-disclosure="chat"]')!
  expect(sheet().querySelector('[data-pick-row="topic"]')).toBeNull()
  expect(disclosure().getAttribute('aria-expanded')).toBe('false')
  await clickElement(disclosure())
  expect(onToggle).not.toHaveBeenCalled()
  expect(disclosure().getAttribute('aria-expanded')).toBe('true')
  const topic = sheet().querySelector<HTMLElement>('[data-pick-row="topic"]')!
  await clickElement(topic)
  expect(onToggle).toHaveBeenCalledExactlyOnceWith('topic')
  const more = sheet().querySelector<HTMLButtonElement>('[data-pick-more-topics="chat"]')!
  expect(more.getAttribute('aria-expanded')).toBe('false')
  await clickElement(more)
  expect(onMore).toHaveBeenCalledExactlyOnceWith('chat')

  await harness.render(<ChatPickSheet {...props} selected={new Set(['topic'])} />)
  await clickElement(disclosure())
  expect(sheet().querySelector('[data-pick-row="topic"]')).toBeNull()
  expect([...sheet().querySelectorAll('button')].some(button => button.textContent === 'Release notes')).toBe(true)
  await harness.render(<ChatPickSheet {...props} sections={chats('release')} query="release" />)
  expect(sheet().querySelector('[data-pick-row="topic"]')).not.toBeNull()
  await harness.render(<ChatPickSheet {...props} />)
  expect(sheet().querySelector('[data-pick-row="topic"]')).toBeNull()
  await clickElement(disclosure())
  await harness.render(<ChatPickSheet {...props} open={false} />)
  await harness.render(<ChatPickSheet {...props} open />)
  expect(disclosure().getAttribute('aria-expanded')).toBe('false')

  await harness.render(<ChatPickSheet {...props} sections={[]} query="missing" selected={new Set(['topic'])} />)
  expect(sheet().querySelector('[data-pick-row="topic"]')).toBeNull()
  expect(sheet().textContent).toContain('No matching chats')
  expect(sheet().textContent).not.toContain('Recent chats')
  const chip = [...sheet().querySelectorAll('button')].find(button => button.textContent === 'Release notes')!
  await clickElement(chip)
  expect(onToggle.mock.calls).toEqual([['topic'], ['topic']])
})

it('keeps mobile single-select immediately actionable through the row', async () => {
  mobileShell.mockReturnValue(true)
  const onToggle = vi.fn()
  await harness.render(
    <ChatPickSheet
      testId="test-picker" title="Pick a chat" placeholder="Find chats" empty="No matching chats"
      query="" onClose={vi.fn()} onQuery={vi.fn()} onToggle={onToggle}
      sections={chats()} selected={new Set(['chat'])}
      actionLabel="Forward" onAction={vi.fn()} single
    />,
  )

  expect(sheet().querySelector('[role="listbox"]')?.getAttribute('aria-multiselectable')).toBe('false')
  expect(action()).toBeNull()
  const row = sheet().querySelector<HTMLElement>('[data-pick-row="chat"]')!
  expect(row.getAttribute('aria-selected')).toBe('true')
  await clickElement(row)
  expect(onToggle).toHaveBeenCalledExactlyOnceWith('chat')
  expect(sheet().querySelector('[data-pick-disclosure="chat"]')?.getAttribute('aria-expanded')).toBe('false')
})

// Forwarding and Share Intake on a phone once hung their own clear button beside a half-width box, shown while empty.
it.each([
  ['desktop', false, {}],
  ['phone', true, {}],
  ['phone forwarding', true, { mobileForward: true }],
  ['phone share intake', true, { mobileShareIntake: true }],
] as const)('clears the search from inside the box only once something is typed (%s)', async (_, mobile, mode) => {
  mobileShell.mockReturnValue(mobile)
  function Picker() {
    const [query, setQuery] = useState('')
    return <ChatPickSheet testId="test-picker" title="Pick chats" placeholder="Find chats" empty="No matching chats"
      query={query} onQuery={setQuery} onClose={vi.fn()} onToggle={vi.fn()} sections={chats(query)} selected={new Set()}
      actionLabel="Forward" onAction={vi.fn()} {...mode} />
  }
  await harness.render(<Picker />)
  const field = () => sheet().querySelector<HTMLElement>('[data-slot="search-field"]')!
  const input = () => field().querySelector<HTMLInputElement>('input')!
  const clears = () => [...sheet().querySelectorAll<HTMLButtonElement>('button')].filter(button => button.getAttribute('aria-label') === field().querySelector('button')?.getAttribute('aria-label'))
  expect(field().querySelector('button')).toBeNull()

  await typeInto(input(), 'release')
  const clear = field().querySelector<HTMLButtonElement>('button')!
  expect(clear).not.toBeNull()
  expect(clears()).toEqual([clear])
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  clear.dispatchEvent(press)
  expect(press.defaultPrevented).toBe(true)
  await clickElement(clear)
  expect(input().value).toBe('')
  expect(document.activeElement).toBe(input())
  expect(field().querySelector('button')).toBeNull()
})
