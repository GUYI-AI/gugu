// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ROW_HOVER_CARD_OPEN_DELAY_MS, RowHoverCardController } from '../../../../../apps/desktop/src/components/ui/rowHoverCardController'

/**
 * The one hover card every list uses (a group's agent rows, the rail's group / person rows, the running-agent pills).
 * Its timing is the product's: time is an input here (fake timers), never a wall-clock wait.
 */

let card: RowHoverCardController
let rowA: HTMLElement
let rowB: HTMLElement
let popup: HTMLElement
let elsewhere: HTMLElement

beforeEach(() => {
  vi.useFakeTimers()
  card = new RowHoverCardController('list')
  const el = (attrs: Record<string, string>) => {
    const node = document.createElement('div')
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value)
    document.body.append(node)
    return node
  }
  rowA = el({ 'data-row-hover-trigger': 'list' })
  rowB = el({ 'data-row-hover-trigger': 'list' })
  popup = el({ 'data-row-hover-card': 'list' })
  elsewhere = el({ 'data-row-hover-trigger': 'another-list' })
})

afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
})

it('opens only after the pointer rests the full delay', () => {
  card.enter('a', 'mouse')
  vi.advanceTimersByTime(ROW_HOVER_CARD_OPEN_DELAY_MS - 1)
  expect(card.activeKey).toBeNull()
  vi.advanceTimersByTime(1)
  expect(card.activeKey).toBe('a')
  expect(ROW_HOVER_CARD_OPEN_DELAY_MS).toBe(400)
})

it('sweeping past a row before the delay opens nothing', () => {
  card.enter('a', 'mouse')
  vi.advanceTimersByTime(200)
  card.leave('a', 'mouse', rowB)
  card.enter('b', 'mouse')
  vi.advanceTimersByTime(200)
  expect(card.activeKey, 'b waits its own full delay').toBeNull()
  vi.advanceTimersByTime(ROW_HOVER_CARD_OPEN_DELAY_MS)
  expect(card.activeKey).toBe('b')
})

it('with a card open, the next row of the list takes it at once', () => {
  card.open('a')
  card.leave('a', 'mouse', rowB)
  expect(card.activeKey, 'stepping onto another row of the list keeps the card until that row takes it').toBe('a')
  card.enter('b', 'mouse')
  expect(card.activeKey).toBe('b')
  expect(vi.getTimerCount()).toBe(0)
})

it('leaving closes at once, unless the pointer goes into the card or onto a row of the same list', () => {
  card.open('a')
  card.leave('a', 'mouse', popup)
  expect(card.activeKey, 'into the card').toBe('a')
  card.leave('a', 'mouse', rowA)
  expect(card.activeKey, 'back from the card to the row').toBe('a')
  card.leave('a', 'mouse', elsewhere)
  expect(card.activeKey, "another list's row is not this list").toBeNull()
  expect(vi.getTimerCount(), 'no grace timer').toBe(0)

  card.open('a')
  card.leave('a', 'mouse', null)
  expect(card.activeKey, 'out of the window').toBeNull()
})

it('a press is not a hover: it closes the card and the row stays closed until the pointer has left it', () => {
  card.enter('a', 'mouse')
  card.press('a', 'mouse')
  vi.advanceTimersByTime(ROW_HOVER_CARD_OPEN_DELAY_MS * 3)
  expect(card.activeKey, 'pressed during the wait').toBeNull()
  card.enter('a', 'mouse')
  vi.advanceTimersByTime(ROW_HOVER_CARD_OPEN_DELAY_MS)
  expect(card.activeKey, 'still on the pressed row').toBeNull()

  card.leave('a', 'mouse', null)
  card.enter('a', 'mouse')
  vi.advanceTimersByTime(ROW_HOVER_CARD_OPEN_DELAY_MS)
  expect(card.activeKey, 'left and came back: a fresh hover').toBe('a')

  card.press('a', 'mouse')
  expect(card.activeKey, 'pressed while open').toBeNull()
})

it('touch never opens it', () => {
  card.enter('a', 'touch')
  vi.advanceTimersByTime(ROW_HOVER_CARD_OPEN_DELAY_MS)
  expect(card.activeKey).toBeNull()
})

it('closing a row only closes its own card, and cancels only its own pending open', () => {
  card.open('b')
  card.close('a')
  expect(card.activeKey).toBe('b')
  card.close('b')
  card.enter('b', 'mouse')
  card.close('a')
  vi.advanceTimersByTime(ROW_HOVER_CARD_OPEN_DELAY_MS)
  expect(card.activeKey).toBe('b')
})

it('rows drawn by others are known by a selector', () => {
  const rail = new RowHoverCardController('rail', '[data-rail] [data-slot="list-row"]')
  const list = document.createElement('div')
  list.setAttribute('data-rail', '')
  const row = document.createElement('div')
  row.setAttribute('data-slot', 'list-row')
  list.append(row)
  document.body.append(list)
  rail.open('a')
  rail.leave('a', 'mouse', row)
  expect(rail.activeKey).toBe('a')
  list.removeAttribute('data-rail')
  rail.leave('a', 'mouse', row)
  expect(rail.activeKey, 'the list is open, not a rail: its rows are not this card').toBeNull()
})

it('tells subscribers each time the open card changes', () => {
  const seen: (string | null)[] = []
  const stop = card.subscribe(() => seen.push(card.readActive()))
  card.open('a')
  card.enter('b', 'mouse')
  card.leave('b', 'mouse', null)
  stop()
  card.open('a')
  expect(seen).toEqual(['a', 'b', null])
})

// A list that asks for the modifier (the topic rows): opens only while Ctrl/Cmd is held.
const key = (type: 'keydown' | 'keyup', name = 'Meta') => window.dispatchEvent(new KeyboardEvent(type, { key: name }))

it('a modifier list opens nothing on a plain hover', () => {
  const topics = new RowHoverCardController('list', undefined, { modifier: true })
  topics.enter('a', 'mouse', false)
  vi.advanceTimersByTime(ROW_HOVER_CARD_OPEN_DELAY_MS * 3)
  expect(topics.activeKey).toBeNull()
})

it('a modifier list opens after the usual wait when the pointer enters with the key held', () => {
  const topics = new RowHoverCardController('list', undefined, { modifier: true })
  topics.enter('a', 'mouse', true)
  vi.advanceTimersByTime(ROW_HOVER_CARD_OPEN_DELAY_MS - 1)
  expect(topics.activeKey).toBeNull()
  vi.advanceTimersByTime(1)
  expect(topics.activeKey).toBe('a')
})

it('a modifier list opens the resting row the usual wait after the key goes down, Ctrl or Cmd', () => {
  for (const name of ['Meta', 'Control']) {
    const topics = new RowHoverCardController('list', undefined, { modifier: true })
    topics.enter('a', 'mouse', false)
    vi.advanceTimersByTime(1000)
    key('keydown', name)
    vi.advanceTimersByTime(ROW_HOVER_CARD_OPEN_DELAY_MS - 1)
    expect(topics.activeKey).toBeNull()
    vi.advanceTimersByTime(1)
    expect(topics.activeKey, name).toBe('a')
    topics.leave('a', 'mouse', elsewhere)
  }
})

it('lifting the key before the card opens cancels it; after, the card stays until the pointer leaves', () => {
  const topics = new RowHoverCardController('list', undefined, { modifier: true })
  topics.enter('a', 'mouse', false)
  key('keydown'); vi.advanceTimersByTime(200); key('keyup')
  vi.advanceTimersByTime(ROW_HOVER_CARD_OPEN_DELAY_MS)
  expect(topics.activeKey, 'cancelled').toBeNull()
  key('keydown'); vi.advanceTimersByTime(ROW_HOVER_CARD_OPEN_DELAY_MS); key('keyup')
  expect(topics.activeKey, 'stays after the key is lifted').toBe('a')
  topics.leave('a', 'mouse', elsewhere)
  expect(topics.activeKey).toBeNull()
})

it('a modifier list does not swap to another row without the key: that row closes the card', () => {
  const topics = new RowHoverCardController('list', undefined, { modifier: true })
  topics.enter('a', 'mouse', true); vi.advanceTimersByTime(ROW_HOVER_CARD_OPEN_DELAY_MS)
  topics.leave('a', 'mouse', rowB)
  topics.enter('b', 'mouse', false)
  expect(topics.activeKey).toBeNull()
  topics.leave('b', 'mouse', rowA)
  topics.enter('a', 'mouse', true)
  expect(topics.activeKey, 'with the key held, nothing open: the usual wait').toBeNull()
})

it('the window losing focus with the key held cancels a pending open (Cmd-Tab away)', () => {
  const topics = new RowHoverCardController('list', undefined, { modifier: true })
  topics.enter('a', 'mouse', false)
  key('keydown'); vi.advanceTimersByTime(100)
  window.dispatchEvent(new Event('blur'))
  vi.advanceTimersByTime(ROW_HOVER_CARD_OPEN_DELAY_MS)
  expect(topics.activeKey).toBeNull()
})

it('a Ctrl/Cmd-click (open beside) flashes no card: the press comes before the wait ends', () => {
  const topics = new RowHoverCardController('list', undefined, { modifier: true })
  topics.enter('a', 'mouse', false)
  key('keydown'); vi.advanceTimersByTime(120)
  topics.press('a', 'mouse')
  vi.advanceTimersByTime(ROW_HOVER_CARD_OPEN_DELAY_MS)
  expect(topics.activeKey).toBeNull()
  key('keydown')
  vi.advanceTimersByTime(ROW_HOVER_CARD_OPEN_DELAY_MS)
  expect(topics.activeKey, 'the pressed row does not open again before the pointer leaves').toBeNull()
})

it('a modifier list stops listening for the key once its row is left or closed', () => {
  const added = vi.spyOn(window, 'addEventListener'), removed = vi.spyOn(window, 'removeEventListener')
  const topics = new RowHoverCardController('list', undefined, { modifier: true })
  topics.enter('a', 'mouse', false)
  topics.leave('a', 'mouse', elsewhere)
  topics.enter('b', 'mouse', false)
  topics.close('b') // the row unmounting
  const count = (spy: typeof added, type: string) => spy.mock.calls.filter(([name]) => name === type).length
  for (const type of ['keydown', 'keyup', 'blur']) expect(count(removed, type), type).toBe(count(added, type))
  key('keydown'); vi.advanceTimersByTime(ROW_HOVER_CARD_OPEN_DELAY_MS)
  expect(topics.activeKey).toBeNull()
  added.mockRestore(); removed.mockRestore()
})
