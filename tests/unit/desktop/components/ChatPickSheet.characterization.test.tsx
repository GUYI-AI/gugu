// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ChatPickSheet } from '../../../../apps/desktop/src/components/chat/ChatPickSheet'
import { clickElement, createReactHarness } from '../../../support/testHarness'

const { mobileShell } = vi.hoisted(() => ({ mobileShell: vi.fn(() => false) }))
vi.mock('../../../../apps/desktop/src/hooks/useMobileShell', () => ({ useMobileShell: mobileShell }))

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  harness = createReactHarness()
  mobileShell.mockReset().mockReturnValue(false)
})
afterEach(() => harness.cleanup())

const sheet = () => document.body.querySelector('[data-testid="test-picker"]')!
const action = () => sheet().querySelector<HTMLButtonElement>('[data-testid="test-picker-action"]')

it('keeps a nested topic selected while its chat is filtered out', async () => {
  const onToggle = vi.fn()
  const onMoreTopics = vi.fn()
  const props = {
    testId: 'test-picker', title: 'Pick chats', placeholder: 'Find chats', empty: 'No matching chats',
    query: '', onClose: vi.fn(), onQuery: vi.fn(), onToggle, onMoreTopics,
    rows: [{ id: 'chat', name: 'Team chat', topics: [{ id: 'topic', name: 'Release notes' }], moreTopics: 2 }],
    actionLabel: 'Forward', onAction: vi.fn(), selected: new Set<string>(), top: <span>Recent chats</span>,
  }
  await harness.render(<ChatPickSheet {...props} />)
  const topic = sheet().querySelector<HTMLElement>('[data-pick-row="topic"]')!
  await clickElement(topic)
  expect(onToggle).toHaveBeenCalledExactlyOnceWith('topic')
  const more = sheet().querySelector<HTMLButtonElement>('[data-pick-more-topics="chat"]')!
  expect(more.getAttribute('aria-expanded')).toBe('false')
  await clickElement(more)
  expect(onMoreTopics).toHaveBeenCalledExactlyOnceWith('chat')

  await harness.render(<ChatPickSheet {...props} rows={[]} query="missing" selected={new Set(['topic'])} />)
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
      rows={[{ id: 'chat', name: 'Team chat' }]} selected={new Set(['chat'])}
      actionLabel="Forward" onAction={vi.fn()} single
    />,
  )

  expect(sheet().querySelector('[role="listbox"]')?.getAttribute('aria-multiselectable')).toBe('false')
  expect(action()).toBeNull()
  const row = sheet().querySelector<HTMLElement>('[data-pick-row="chat"]')!
  expect(row.getAttribute('aria-selected')).toBe('true')
  await clickElement(row)
  expect(onToggle).toHaveBeenCalledExactlyOnceWith('chat')
})
