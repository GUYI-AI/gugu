// @vitest-environment jsdom
// A session's stream reads its pages the way its line names them, and reads what a page left out or did not reach
// itself, once, for every page showing the session: the page before the oldest turn held, a held turn whole.
import 'fake-indexeddb/auto'
import { expect, it, vi } from 'vitest'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { LeanPage, TimelineAfterResult } from '@gugu/session-core/session-record/contract'
import { followSessionStream, type TimelineStreamClient } from '@/components/session-watch/session-stream'
import { sessionStreamKey, sessionStreams } from '@/components/session-watch/timeline-cache'

const turn = (id: string, seq: number, form: 'held' | 'whole'): TranscriptTurn => ({
  id, seq, initiator: 'user',
  items: [{ kind: 'execute-tool-call', id: `${id}:call`, seq: 1, toolCallId: 'call', title: 'cat', status: 'done', ...(form === 'held' ? { held: true } : { outputText: 'whole' }) }],
} as unknown as TranscriptTurn)

/** A machine holding turns t1…t4: pages asked folded hold their turns back, pages asked whole do not. */
function machine(pages: TimelineStreamClient['pages']) {
  const ids = ['t1', 't2', 't3', 't4']
  const page = (wanted: string[], lean?: LeanPage) => wanted.map((id) => turn(id, ids.indexOf(id) + 1, lean === 'folded' ? 'held' : 'whole'))
  let push: ((result: TimelineAfterResult) => void) | undefined
  const client = {
    pages, keeps: false,
    fetchSnapshot: vi.fn(async (_device: string, _session: string, limit?: number, lean?: LeanPage) =>
      ({ cursor: { epoch: 'e', seq: 4 }, turns: page(ids.slice(-(limit ?? 2)), lean), settlements: [], hasOlder: true })),
    fetchOlder: vi.fn(async (_device: string, _session: string, before: string, limit?: number, lean?: LeanPage) => {
      const at = ids.indexOf(before)
      const from = Math.max(0, at - (limit ?? 1))
      return { epoch: 'e', turns: page(ids.slice(from, at), lean), hasOlder: from > 0 }
    }),
    fetchAfter: vi.fn(async (): Promise<TimelineAfterResult> => { throw new Error('not asked here') }),
    subscribeSession: vi.fn(async () => undefined),
    unsubscribeSession: vi.fn(async () => undefined),
    subscribeSessionEvents: (_device: string, _id: string, receive: (result: TimelineAfterResult) => void) => { push = receive; return () => { push = undefined } },
    onLinkChange: () => () => undefined,
  } satisfies TimelineStreamClient
  return { client, push: (result: TimelineAfterResult) => push?.(result) }
}

async function opened(sessionId: string, pages: TimelineStreamClient['pages']) {
  const { client, push } = machine(pages)
  const failed = vi.fn()
  const reader = followSessionStream({ client, deviceId: 'dev', sessionId, enabled: true }, failed)
  const turns = () => sessionStreams.get()[sessionStreamKey({ deviceId: 'dev', sessionId })]?.timeline.turns ?? []
  await vi.waitFor(() => expect(turns()).toHaveLength(pages.first ?? 2))
  return { client, push, reader, failed, turns }
}
const held = (turns: readonly TranscriptTurn[]) => turns.map((one) => `${one.id}:${(one.items[0] as { held?: true }).held ? 'held' : 'whole'}`)

it('asks for every page in the form and size its line names', async () => {
  const { client, reader } = await opened('s-form', { first: 1, older: 2, lean: 'folded' })
  expect(client.fetchSnapshot).toHaveBeenCalledWith('dev', 's-form', 1, 'folded')
  expect(client.subscribeSession).toHaveBeenCalledWith('dev', 's-form', expect.any(String), { epoch: 'e', seq: 4 }, 'folded')
  await reader.older()
  expect(client.fetchOlder).toHaveBeenCalledWith('dev', 's-form', 't4', 2, 'folded')
  reader.detach()
})

it('reads the page before the oldest turn held into the stream and says which turns it added; two asks at once are one read', async () => {
  const { client, reader, turns } = await opened('s-older', { lean: 'folded' })
  const [first, second] = await Promise.all([reader.older(), reader.older()])
  expect(client.fetchOlder).toHaveBeenCalledTimes(1)
  expect(first.map((one) => one.id)).toEqual(['t2'])
  expect(second).toBe(first)
  expect(turns().map((one) => one.id)).toEqual(['t2', 't3', 't4'])
  reader.detach()
})

it('reads back to a turn it is told lies above, through the turns it is told of, and says which turns it added', async () => {
  const { client, reader, turns } = await opened('s-back', { first: 1, older: 1 })
  // t4 is held. The rail knows t3 above it (it does not show t2); t4 itself, already held, is no cut.
  const t1 = (turn: { id: string }) => turn.id === 't1'
  const added = await reader.older({ through: ['t4', 't3'], reach: t1 })
  expect(added.map((one) => one.id)).toEqual(['t1', 't2', 't3'])
  expect(turns().map((one) => one.id)).toEqual(['t1', 't2', 't3', 't4'])
  expect(client.fetchOlder.mock.calls.map((call) => call[2])).toEqual(['t4', 't3', 't2'])
  expect(await reader.older({ through: [], reach: t1 })).toEqual([])
  reader.detach()
})

it('an older page that arrives after the timeline was reset is not put in front of the new one', async () => {
  const { client, push, reader, turns } = await opened('s-reset', { lean: 'folded' })
  let answer!: () => void
  client.fetchOlder.mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve({ epoch: 'e', turns: [turn('t2', 2, 'held')], hasOlder: true }) }))
  const asked = reader.older()
  push({ ok: false, reset: 'source_replaced', snapshot: { cursor: { epoch: 'e2', seq: 1 }, turns: [turn('n1', 1, 'whole')], settlements: [], hasOlder: false } })
  answer()
  expect(await asked).toEqual([])
  expect(turns().map((one) => one.id)).toEqual(['n1'])
  reader.detach()
})

it('reads a held turn whole when a row of it comes on screen, for every page showing the stream', async () => {
  const { client, reader, turns } = await opened('s-held', { lean: 'folded' })
  const other = followSessionStream({ client, deviceId: 'dev', sessionId: 's-held', enabled: true })
  expect(held(turns())).toEqual(['t3:held', 't4:held'])
  reader.fillHeld('t3:call')
  await vi.waitFor(() => expect(held(turns())).toEqual(['t3:whole', 't4:held']))
  // The turn whole: the one before the turn after it, asked with no form.
  expect(client.fetchOlder).toHaveBeenCalledWith('dev', 's-held', 't4', 1)
  other.fillHeld('t4:call')
  await vi.waitFor(() => expect(held(turns())).toEqual(['t3:whole', 't4:whole']))
  expect(client.fetchSnapshot).toHaveBeenLastCalledWith('dev', 's-held', 1)
  reader.detach()
  other.detach()
})

it('a line whose pages are whole holds nothing back: a row on screen reads nothing again', async () => {
  const { client, reader, turns } = await opened('s-whole', {})
  expect(held(turns())).toEqual(['t3:whole', 't4:whole'])
  reader.fillHeld('t3:call')
  await new Promise((resolve) => setTimeout(resolve, 60))
  expect(client.fetchOlder).not.toHaveBeenCalled()
  expect(client.fetchSnapshot).toHaveBeenCalledTimes(1)
  reader.detach()
})

it('tells the page that asked when a held turn cannot be read whole', async () => {
  const { client, reader, failed } = await opened('s-failed', { lean: 'folded' })
  client.fetchOlder.mockRejectedValueOnce(new Error('no answer'))
  reader.fillHeld('t3:call')
  await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1))
  reader.detach()
})
