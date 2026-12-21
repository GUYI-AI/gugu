import { expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { ChatWindowCache } from '@/store/chatWindowCache'

function setup() {
  const listed = new Set(['group', 'topic', 'another'])
  const cache = new ChatWindowCache('me', undefined, undefined, undefined, id => listed.has(id))
  const stops: string[] = []
  const enter = (id: string, passive = false, settled = true) => {
    const listener = vi.fn()
    const leave = cache.subscribe(id, listener, () => {
      cache.patchView(id, { openSettled: settled })
      return () => { stops.push(id) }
    }, { passive, following: true })
    return { leave, listener }
  }
  return { cache, enter, stops, listed }
}

it('continues receiving the last room with no reader and starts a fresh opening on return', () => {
  const { cache, enter, stops } = setup()
  const { leave, listener } = enter('topic')
  leave()
  listener.mockClear()
  cache.set('topic', [{ id: 'next', chat_id: 'topic', seq: 2, content_type: 'text', content: 'new' } as MessageItem])
  expect(listener).not.toHaveBeenCalled()
  expect(cache.isObserved('topic')).toBe(false)
  expect(cache.getHistory('topic')).toBeUndefined()
  expect(cache.isFollowingTail('topic')).toBe(false)
  expect(stops).toEqual([])
  expect(cache.view('topic', {}).messageWindow.messages.map(m => m.id)).toEqual(['next'])
  enter('topic').leave()
  expect(stops).toEqual(['topic'])
  cache.releasePrevious()
  expect(stops).toEqual(['topic', 'topic'])
})

it('keeps two rooms receiving during a three-room switch and evicts the least recently visited', () => {
  const { enter, stops, cache } = setup()
  enter('topic').leave()
  enter('group').leave()
  expect(stops).toEqual([])
  enter('topic').leave()
  expect(stops).toEqual(['topic'])
  enter('another').leave()
  expect(stops).toEqual(['topic', 'group'])
  cache.releasePrevious()
  cache.releasePrevious()
  expect(stops).toEqual(['topic', 'group', 'topic', 'another'])
})

it('releases each room independently when its group leaves or its cache is deleted', () => {
  const { cache, enter, stops, listed } = setup()
  enter('topic').leave()
  enter('group').leave()
  listed.delete('group')
  cache.releaseIfUnlisted()
  expect(stops).toEqual(['group'])
  cache.delete('topic')
  cache.releasePrevious()
  expect(stops).toEqual(['group', 'topic'])
})

it('does not retain an unlisted room, preview or unfinished open', () => {
  const { enter, stops } = setup()
  enter('private').leave()
  enter('group', true).leave()
  enter('topic', false, false).leave()
  expect(stops).toEqual(['private', 'group', 'topic'])
})

it('applies a seat change from the group head while its previous message channel is alive', () => {
  const stop = vi.fn()
  const cache = new ChatWindowCache('me', () => true, () => 3, undefined, () => true)
  cache.set('group', [{ id: 'one', chat_id: 'group', seq: 1, content_type: 'text' } as MessageItem])
  const leave = cache.subscribe('group', vi.fn(), () => stop)
  cache.patchView('group', { openSettled: true, memberReadSeqs: { a: 2, b: 1 }, memberJoinSeqs: { a: 0, b: 0 } })
  leave()
  cache.rosterSaid('group', 4, [{ user_id: 'b', left: true, type: 'human', role: null, listen_mode: null, joined_at: null, person: null }])
  expect(stop).not.toHaveBeenCalled()
  expect(cache.view('group', {}).memberReadSeqs).toEqual({ a: 2 })
  cache.releasePrevious()
})
