// @vitest-environment node
// Seen in the product: my other device cleared the open conversation's history; the next message never showed and was
// never read until the conversation was opened again. The store dropped the cleared rows one by one, the window kept the
// tail it had seen as "seen", and the empty tail the conversation re-opened with claimed newer rows and stopped
// following the tail.
import { expect, it } from 'vitest'
import { ChatHistoryWindow } from '../../../../apps/desktop/src/store/chatHistoryWindow'
import { message } from '../../../support/testHarness'

const row = (seq: number) => message({ id: `m${seq}`, chat_id: 'c', seq, created_at: `2026-11-29T00:00:0${seq}Z` })

it('when the rows I saw are gone, the next message lands at the tail and is followed', () => {
  const window = new ChatHistoryWindow(null)
  window.reset('c', [row(1), row(2)])
  window.update(previous => previous.filter(item => item.seq !== 2))
  window.update(previous => previous.filter(item => item.seq !== 1))
  window.establishTail([])
  expect(window.isFollowingTail()).toBe(true)
  window.update(previous => [...previous, row(3)])
  expect(window.getSnapshot().messages.map(item => item.seq)).toEqual([3])
  expect(window.getSnapshot().hasNewer).toBe(false)
})

it('a deleted row below the tail leaves what I saw as seen', () => {
  const window = new ChatHistoryWindow(null)
  window.reset('c', [row(1), row(2), row(3)])
  window.update(previous => previous.filter(item => item.seq !== 2))
  expect(window.getSnapshot().latestSeen).toBe(3)
})
