// @vitest-environment jsdom
// A conversation my list does not hold (a topic I read without a seat), opened again after a restart: open_chat is asked
// from the stored number, answers "nothing changed" with no rows, and the stored messages are what is shown.
import { act, createElement, useLayoutEffect } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { createReactHarness, renderWithAppProviders, WAIT } from '../../../support/testHarness'
import { createAccountListStub } from '../../../support/accountListStub'
import { freshLink } from '../../../support/freshLink'
import { open_chat as sample } from '../../../fixtures/delivery/conversation-reads.json'

const TOPIC = '99999999-0000-4000-8000-0000000000a1'
const { rpc, openImRepositoryMock } = vi.hoisted(() => ({ rpc: vi.fn(), openImRepositoryMock: vi.fn() }))
const list = createAccountListStub()
vi.mock('../../../../apps/desktop/src/lib/sync/accountList', () => ({ createAccountList: (at: Parameters<typeof list.create>[0]) => list.create(at) }))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: { rpc }, dataClient: {}, identityDb: {} }))
vi.mock('../../../../apps/desktop/src/lib/connection', () => ({
  listenAccount: () => () => {}, listenTo: () => () => {}, stands: () => true, onSettled: () => () => {},
  listen: (_topic: string, _event: string, _on: unknown, onState?: (state: 'stood') => void) => { queueMicrotask(() => onState?.('stood')); return () => {} },
}))
vi.mock('../../../../apps/desktop/src/lib/imRepository', async original => ({
  ...await original<typeof import('../../../../apps/desktop/src/lib/imRepository')>(), openImRepository: openImRepositoryMock,
}))
vi.mock('../../../../apps/desktop/src/lib/identityReadAdapter', () => ({ readDisplayIdentities: async () => [] }))
const { ChatProvider } = await import('../../../../apps/desktop/src/store/chat')
const { useChatStore } = await import('../../../../apps/desktop/src/store/chatContext')
const { useChatConversation } = await import('../../../../apps/desktop/src/store/useChatConversation')
const { createMemoryLocalSyncDb } = await import('../../../../apps/desktop/src/lib/localSyncDb')

/** The topic's rows on the server, and open_chat over them: the newest page only for a reader whose tail is behind. */
let sent = 0
const row = (seq: number) => ({ ...sample.latest[0], id: `m${seq}`, seq, ev: seq, content: `message ${seq}`, is_whisper: false, to_user_ids: null })
const server = async (name: string, args: { p_tail_seq: number }) => {
  if (name !== 'open_chat') throw new Error(`unexpected ${name}`)
  const all = Array.from({ length: sent }, (_, i) => row(i + 1))
  return { error: null, data: { ...sample, ev: sent, latest_seq: sent, changed: [], latest: args.p_tail_seq < sent ? all.slice(-30) : null } }
}
const asked = () => rpc.mock.calls.map(([, args]) => ({ tail: args.p_tail_seq, ranges: args.p_ranges.length }))

type Frame = { seqs: number[]; loading: boolean }
let frames: Frame[] = []
function Topic() {
  const line = useChatConversation(TOPIC, useChatStore('conversations').conversations)
  useLayoutEffect(() => { frames.push({ seqs: line.messages.map(message => message.seq), loading: line.loadingMessages }) })
  return null
}
/** One run of the app: the account's in-memory windows start empty, as on a launch; the message store stays on disk. */
async function run(body: () => Promise<void>) {
  const actual = await vi.importActual<typeof import('../../../../apps/desktop/src/lib/imRepository')>('../../../../apps/desktop/src/lib/imRepository')
  openImRepositoryMock.mockResolvedValue(await actual.openImRepository('user1', { adapter: createMemoryLocalSyncDb() }))
  rpc.mockClear()
  frames = []
  const harness = createReactHarness()
  await renderWithAppProviders(harness, createElement(ChatProvider, null, createElement(Topic)), { auth: { id: 'user1' } })
  try { await body() } finally { await harness.cleanup() }
}
const settled = (check: () => void) => act(async () => { await vi.waitFor(check, WAIT) })
const opened = () => settled(() => { expect(rpc).toHaveBeenCalledTimes(1); expect(frames.at(-1)!.loading).toBe(false) })
const seqs = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)

beforeEach(() => {
  freshLink()
  list.reset()
  list.rows = []
  rpc.mockReset().mockImplementation(server)
})

it.each([3, 40])('shows the stored messages of a topic of %i after a restart, when nothing changed', async (count) => {
  sent = count
  const newest = seqs(Math.max(1, count - 29), count)
  await run(async () => {
    await opened()
    expect(asked()).toEqual([{ tail: 0, ranges: 0 }]) // nothing kept: read from the start
    expect(frames.at(-1)!.seqs).toEqual(newest)
  })
  await run(async () => {
    await opened()
    expect(asked()).toEqual([{ tail: count, ranges: 1 }])
    expect((await rpc.mock.results[0]!.value).data.latest).toBeNull()
    expect(frames.at(-1)!.seqs).toEqual(newest)
    // Never drawn as a conversation without messages on the way.
    expect(frames.filter(frame => !frame.loading && !frame.seqs.length)).toEqual([])
  })
})

it('shows the stored messages before the server answers', async () => {
  sent = 3
  await run(opened)
  rpc.mockImplementation(() => new Promise(() => {}))
  await run(async () => {
    await settled(() => expect(rpc).toHaveBeenCalledTimes(1))
    expect(frames.at(-1)).toEqual({ seqs: [1, 2, 3], loading: false })
  })
})
