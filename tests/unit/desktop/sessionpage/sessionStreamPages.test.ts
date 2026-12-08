// @vitest-environment jsdom
// A session's stream reads its pages the way its line names them, and reads what a page left out or did not reach
// itself, once, for every page showing the session: the page before the oldest turn held, a held turn whole.
import 'fake-indexeddb/auto'
import { expect, it, vi } from 'vitest'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { LeanPage, TimelineAfterResult } from '@gugu/session-core/session-record/contract'
import { followSessionStream, type TimelineStreamClient } from '@/components/session-watch/session-stream'
import { sessionStreamKey, sessionStreams } from '@/components/session-watch/timeline-cache'
import { folderPictureSize } from '@/components/markdown/pictureBox'

// The records of linked pictures, read as the words arrive (`readLinkedPictureSizes`): here the test answers them.
const records = vi.hoisted(() => ({ fileMetadata: vi.fn() }))
vi.mock('@/lib/fileAccess', () => records)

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

it('a page that links pictures not known here lands once their records are in, read together, and what came after it lands after it', async () => {
  const a = 'aaaaaaaa-1111-4111-8111-111111111111', b = 'bbbbbbbb-2222-4222-8222-222222222222'
  const said = (id: string, text: string): TranscriptTurn => ({ id, seq: 1, initiator: 'user', items: [{ kind: 'message', id: `${id}:m`, seq: 0, role: 'user', text }] } as unknown as TranscriptTurn)
  const { client, push } = machine({})
  client.fetchSnapshot.mockResolvedValueOnce({ cursor: { epoch: 'e', seq: 1 }, hasOlder: false, settlements: [],
    turns: [said('p1', `look ![Image 1](gugu-file://${a}) and [b.png](gugu-file://${b})`)] })
  const answers: Array<() => void> = []
  records.fileMetadata.mockImplementation((itemId: string) => new Promise((resolve) => answers.push(() =>
    resolve({ status: 'ready', revision: { width: itemId === a ? 1600 : 300, height: itemId === a ? 1000 : 1200 } }))))
  const reader = followSessionStream({ client, deviceId: 'dev', sessionId: 's-pictures', enabled: true })
  const turns = () => sessionStreams.get()[sessionStreamKey({ deviceId: 'dev', sessionId: 's-pictures' })]?.timeline.turns ?? []
  await vi.waitFor(() => expect(records.fileMetadata).toHaveBeenCalledTimes(2))
  await new Promise((done) => setTimeout(done, 20))
  expect(turns()).toEqual([])
  for (const answer of answers.splice(0)) answer()
  await vi.waitFor(() => expect(turns().map((one) => one.id)).toEqual(['p1']))
  expect(folderPictureSize(a)).toEqual({ width: 1600, height: 1000 })
  expect(folderPictureSize(b)).toEqual({ width: 300, height: 1200 })
  // A pushed turn whose picture is not known waits for its record; a plain one pushed after it does not overtake it.
  await vi.waitFor(() => expect(client.subscribeSession).toHaveBeenCalled())
  const c = 'cccccccc-3333-4333-8333-333333333333'
  const p1 = turns()[0]!, p2 = said('p2', `![Image 1](gugu-file://${c})`)
  push({ ok: false, reset: 'source_replaced', snapshot: { cursor: { epoch: 'e2', seq: 2 }, turns: [p1, p2], settlements: [], hasOlder: false } })
  push({ ok: false, reset: 'source_replaced', snapshot: { cursor: { epoch: 'e3', seq: 3 }, turns: [p1, p2, said('p3', 'plain')], settlements: [], hasOlder: false } })
  await new Promise((done) => setTimeout(done, 20))
  expect(turns().map((one) => one.id)).toEqual(['p1'])
  for (const answer of answers.splice(0)) answer()
  await vi.waitFor(() => expect(turns().map((one) => one.id)).toEqual(['p1', 'p2', 'p3']))
  expect(records.fileMetadata).toHaveBeenCalledTimes(3)
  reader.detach()
})
