// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bindMembers } from '../../../support/rosterCells'
import { TopicInviteSheet } from '@/components/chat/RoomCardActions'
import { publishSelfIdentity } from '@/lib/selfIdentityBridge'
import { AppUnreadBindingSection } from '@renderer/features/apps/panel/app-unread-binding-section'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { chat, clickElement, createReactHarness, displayIdentity, renderWithAppProviders, typeInto } from '../../../support/testHarness'

let ui: ReturnType<typeof createReactHarness>
const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
const ids = () => [...document.querySelectorAll<HTMLElement>('[data-pick-row]')].map(row => row.dataset.pickRow)

beforeEach(() => { ui = createReactHarness() })
afterEach(() => { ui.cleanup(); publishSelfIdentity(null) })

it('searching a topic invitation never offers existing participants or people outside the source', async ({ onTestFinished }) => {
  const identitiesById = Object.fromEntries(['self', 'joined', 'outside', 'can-invite'].map(id =>
    [id, displayIdentity(id, { display_name: '设计' })]))
  onTestFinished(bindMembers('self', { group: ['self', 'joined', 'can-invite'], topic: ['joined'] }))
  const source = chat({ id: 'group', kind: 'group' })
  const topic = chat({ id: 'topic', kind: 'topic', source_chat_id: 'group' })
  await renderWithAppProviders(ui, <TopicInviteSheet chat={topic} onClose={vi.fn()} />, {
    auth: { id: 'self' }, chat: { identitiesById, chats: [source, topic] },
  })
  await typeInto(byId('topic-invite-picker').querySelector('input')!, 'sheji')
  expect(ids()).toEqual(['can-invite'])
})

async function openBindingPicker() {
  const visible = ['设计评审', '设计'].map((name, index) => ({ id: 'room-' + index, name, kind: 'group' as const }))
  const choices = { ownerId: 'self', authority: 'revision', selected: null, chats: visible }
  const setUnreadBinding = vi.fn(async () => ({ success: true as const }))
  const api = { unreadBindingChoices: async () => ({ success: true as const, data: choices }), setUnreadBinding }
  publishSelfIdentity({ userId: 'self', displayName: 'Me', guguNumber: null })
  await renderWithAppProviders(ui, <AppUnreadBindingSection extensionId="mail" name="inbox" api={api}
    disabled={false} translate={translateSessionMessage} />, {
    chat: { chats: [...visible.map(item => chat({ ...item, avatar: null })), chat({ id: 'outside', kind: 'group', name: '设计' })] },
  })
  await clickElement(byId('app-unread-binding-choose'))
  const input = byId('app-unread-binding-sheet').querySelector('input')!
  const press = (key: string) => act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
  return { input, setUnreadBinding, press }
}

it.each([
  { query: '🚀', expected: [] },
  { query: '!!!', expected: [] },
  { query: '   ', expected: ['room-0', 'room-1'] },
])('does not bind the first chat on Enter when "$query" has no searchable characters', async ({ query, expected }) => {
  const { input, setUnreadBinding, press } = await openBindingPicker()
  expect(ids()).toEqual(['room-0', 'room-1'])
  await typeInto(input, query)
  await press('Enter')
  expect(setUnreadBinding).not.toHaveBeenCalled()
  expect(ids()).toEqual(expected)
  await typeInto(input, '')
  expect(ids()).toEqual(['room-0', 'room-1'])
})

it('discards the arrow selection when the query changes, even if the same rows return', async () => {
  const { input, setUnreadBinding, press } = await openBindingPicker()
  const active = () => document.querySelector<HTMLElement>('[data-pick-row][data-selected]')?.dataset.pickRow
  await typeInto(input, '设计')
  expect(ids()).toEqual(['room-1', 'room-0'])
  await press('ArrowDown')
  expect(active()).toBe('room-0')
  await typeInto(input, '!!!')
  expect(ids()).toEqual([])
  await typeInto(input, '   ')
  expect(ids()).toEqual(['room-0', 'room-1'])
  await press('Enter')
  expect(setUnreadBinding).not.toHaveBeenCalled()
  expect(active()).toBeUndefined()

  await typeInto(input, '设计')
  expect(active()).toBe('room-1')
  await press('ArrowDown')
  await press('Enter')
  expect(setUnreadBinding).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ chatId: 'room-0' }))
})

it('ranks only the conversations offered for binding and submits the selected one', async () => {
  const { input, setUnreadBinding } = await openBindingPicker()
  await typeInto(input, 'sj')
  expect(ids()).toEqual(['room-0', 'room-1'])
  await typeInto(input, '设计')
  expect(ids()).toEqual(['room-1', 'room-0'])
  await clickElement(document.querySelector<HTMLElement>('[data-pick-row="room-1"]')!)
  expect(setUnreadBinding).toHaveBeenCalledExactlyOnceWith({
    extensionId: 'mail', name: 'inbox', ownerId: 'self', authority: 'revision', chatId: 'room-1',
  })
})
