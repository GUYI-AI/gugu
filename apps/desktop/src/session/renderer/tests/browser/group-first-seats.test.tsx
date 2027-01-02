// What a group's mosaic reads: four seats of each group on screen, never a roster, and nothing for what is not looked at.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Avatar } from '@/components/Avatar'
import { publishChatSummaries } from '@/lib/chatSummariesBridge'
import { installIdentityDirectoryBridge, publishIdentityDirectory } from '@/lib/identityDirectoryBridge'
import { followRendererSession } from '@/lib/replica'
import { announceRoomChange } from '@/lib/roomChanges'
import { chatDb } from '@/lib/supabase'
import { announceTopicLineChange } from '@/lib/topicLineChanges'
import { displayIdentity } from '../../../../../../../tests/support/testHarness'
import '@/styles/tokens.css'

const PEOPLE = ['a', 'b', 'c', 'd', 'e']
/** Every request: its group, and the query it was made with. */
const asked: Array<{ name: string; chatId: string; limit?: number; order: string[] }> = []
let answer: (chatId: string) => Promise<{ data: unknown; error: { message: string } | null }>
let atOnce = 0, most = 0
/** Answers held back, each let go by calling it. */
const landing: Array<() => void> = []
const land = () => { for (const go of landing.splice(0)) go() }
let test = 0
/** Groups of this test alone: a version or a failure of a group is remembered by its id. */
const id = (n: number) => `t${test}-${n}`

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  test += 1
  asked.length = 0; atOnce = 0; most = 0
  answer = async () => ({ data: PEOPLE.slice(0, 4).map(user_id => ({ user_id, joined_at: '2026-01-01' })), error: null })
  vi.spyOn(chatDb, 'rpc').mockImplementation(((name: string, args: { p_chat_id: string }) => {
    const ask: (typeof asked)[number] = { name, chatId: args.p_chat_id, order: [] }
    const query = {
      select: () => query,
      order: (column: string) => { ask.order.push(column); return query },
      limit: (count: number) => { ask.limit = count; return query },
      abortSignal: async () => {
        asked.push(ask)
        most = Math.max(most, ++atOnce)
        try { return await answer(ask.chatId) } finally { atOnce -= 1 }
      },
    }
    return query
  }) as never)
  followRendererSession('SIGNED_IN', 'me')
  installIdentityDirectoryBridge()
  publishIdentityDirectory(Object.fromEntries(PEOPLE.map(person => [person, displayIdentity(person, { type: 'human', display_name: person })])), null)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  land()
  await act(async () => root.unmount())
  host.remove()
  publishChatSummaries([])
  followRendererSession('SIGNED_OUT', null)
  vi.restoreAllMocks()
})

const after = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })
const asks = (count: number) => vi.waitFor(async () => { await after(10); expect(asked.length).toBeGreaterThanOrEqual(count) }, { timeout: 5_000 })
const faces = () => host.querySelectorAll('[data-group-face=members]').length
async function list(count: number, style: React.CSSProperties = {}): Promise<HTMLElement> {
  publishChatSummaries(Array.from({ length: count }, (_, n) => ({ id: id(n), kind: 'group', name: `g${n}`, first_unread: null, calls: 0 })))
  await act(async () => root.render(
    <div data-scroller="" style={{ height: 300, overflowY: 'auto', ...style }}>
      {Array.from({ length: count }, (_, n) => <div key={n} style={{ height: 50 }}><Avatar name={`g${n}`} seed={id(n)} variant="group" size={40} /></div>)}
    </div>))
  return host.querySelector<HTMLElement>('[data-scroller]')!
}

it('reads the first four of the groups on screen and a little past them, four requests at a time', async () => {
  const at = answer
  answer = async (chatId) => { await new Promise<void>(resolve => { landing.push(resolve) }); return at(chatId) }
  await list(100)
  await asks(4)
  await after(50)
  expect(asked).toHaveLength(4)
  for (let i = 0; i < 20; i += 1) { land(); await after(10) }
  expect(most).toBe(4)
  // 300 px of list and 200 px ahead: ten rows of fifty.
  expect(asked.map(ask => ask.chatId)).toEqual(Array.from({ length: asked.length }, (_, n) => id(n)))
  expect(asked.length).toBeGreaterThanOrEqual(6)
  expect(asked.length).toBeLessThanOrEqual(11)
  expect(asked[0]).toMatchObject({ name: 'list_member_ids', limit: 4, order: ['joined_at', 'user_id'] })
  expect(faces()).toBe(asked.length)
})

it('asks for nothing in a hidden list, and reads once it is shown', async () => {
  const scroller = await list(20, { display: 'none' })
  await after(200)
  expect(asked).toHaveLength(0)
  scroller.style.display = 'block'
  await asks(6)
  await after(200)
  const before = asked.length
  scroller.style.display = 'none'
  await after(50)
  act(() => { for (let n = 0; n < 20; n += 1) announceTopicLineChange('me', id(n), { kind: 'all' }) })
  await after(2_200)
  expect(asked).toHaveLength(before)
})

it('asks for nothing flung past, only for where the scroll stops', async () => {
  const scroller = await list(200)
  await asks(6)
  await after(200)
  asked.length = 0
  for (let step = 1; step <= 20; step += 1) { scroller.scrollTop = step * 300; await after(20) }
  expect(asked).toHaveLength(0)
  await asks(6)
  await after(200)
  // It stopped at row 120.
  for (const ask of asked) expect(Math.abs(Number(ask.chatId.split('-')[1]) - 123)).toBeLessThanOrEqual(8)
})

it('shows the name of a group whose read failed, alone, and does not ask again when it comes back on screen', async () => {
  const at = answer
  answer = async chatId => chatId === id(0) ? { data: null, error: { message: 'timed out' } } : at(chatId)
  const scroller = await list(3)
  await asks(3)
  await after(100)
  expect(host.querySelectorAll('[data-group-face=name]')).toHaveLength(1)
  expect(faces()).toBe(2)
  for (let i = 0; i < 3; i += 1) {
    scroller.style.display = 'none'
    await after(50)
    scroller.style.display = 'block'
    await after(50)
  }
  expect(asked.filter(ask => ask.chatId === id(0))).toHaveLength(1)
})

it('reads again when one of the four moved or its channel stood again, not when others come and go', async () => {
  await list(1)
  await asks(1)
  await after(100)
  expect(asked).toHaveLength(1)
  const seat = (user_id: string, left: boolean) => ({ user_id, left, type: 'human', role: null, listen_mode: null, joined_at: null, person: null, last_read_seq: 0, joined_seq: 0 }) as never
  act(() => { announceRoomChange('me', id(0), 'roster', 5, [seat('e', false)]); announceRoomChange('me', id(0), 'roster', 6, [seat('e', true)]); announceRoomChange('me', id(0), 'roster', 6) })
  await after(2_200)
  expect(asked).toHaveLength(1)
  answer = async () => ({ data: ['b', 'c'].map(user_id => ({ user_id })), error: null })
  act(() => announceRoomChange('me', id(0), 'roster', 7, [seat('a', true)]))
  await after(2_200)
  expect(asked).toHaveLength(2)
  expect([...host.querySelectorAll('[data-group-face=members] text')].map(text => text.textContent)).toEqual(['B', 'C'])
  // Versions in between were missed: who moved is not known.
  act(() => announceRoomChange('me', id(0), 'roster', 9, [seat('e', false)]))
  act(() => announceTopicLineChange('me', id(0), { kind: 'all' }))
  await after(2_200)
  expect(asked).toHaveLength(3)
}, 15_000)
