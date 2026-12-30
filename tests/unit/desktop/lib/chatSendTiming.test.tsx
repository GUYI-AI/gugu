// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../../support/testHarness'
import { MessageSendStatus } from '../../../../apps/desktop/src/components/chat/MessageSendStatus'
import { authBoundedFetch, setAccessTokenOwner } from '../../../../apps/desktop/src/lib/authBoundedFetch'
import { chatSendTimings, finishChatSendTiming, startChatSendTiming } from '../../../../apps/desktop/src/lib/chatSendTiming'

const record = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/lib/log', () => ({ rendererLogger: () => ({ info: record, warn: record }) }))
vi.mock('../../../../apps/desktop/src/store/chatContext', () => ({ useChatStore: () => ({}) }))
vi.mock('../../../../apps/desktop/src/components/chat/MessageAlbumContext', () => ({ useMessageAlbum: () => null }))
vi.mock('../../../../apps/desktop/src/components/chat/FailedSendStatus', () => ({ FailedSendStatus: () => null }))
vi.mock('../../../../apps/desktop/src/hooks/useContactAliases', () => ({ useContactAliases: () => ({}) }))

const url = 'https://db.example.test/rest/v1/rpc/send_message_with_overlays'
const body = JSON.stringify({ p_message_id: 'one', p_content: 'private words' })
const init = { method: 'POST', body }
afterEach(() => {
  setAccessTokenOwner(null)
  chatSendTimings.clear()
  record.mockReset()
  vi.restoreAllMocks()
})

it('splits the existing dispatch, response and acknowledgement without consuming the caller’s body', async () => {
  let now = 10
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  startChatSendTiming('one', 0)
  const timing = chatSendTimings.get('one')!
  Object.assign(timing, { enqueue: 1, prepare: 4, deliver: 8 })
  const response = await authBoundedFetch(url, init, async () => {
    now = 3010
    const r = new Response('reply', { headers: { 'x-kong-upstream-latency': '2911', 'x-kong-proxy-latency': '3, 4', 'secret': 'private header' } })
    const copy = r.clone()
    vi.spyOn(r, 'clone').mockReturnValue(copy)
    vi.spyOn(copy, 'arrayBuffer').mockImplementation(async () => { now = 3040; return new ArrayBuffer(0) })
    return r
  })
  expect(await response.text()).toBe('reply')
  timing.response = 3050
  now = 3078
  finishChatSendTiming('one', true)
  expect(record.mock.calls[0]![0]).toMatchObject({ submitToEnqueueMs: 1, enqueueToPrepareMs: 3, prepareToDeliverMs: 4,
    deliverToRestMs: 2, restToHttpMs: 0, dispatchToHeadersMs: 3000, headersToBodyMs: 30, bodyToResponseMs: 10,
    kongUpstreamMs: 2911, kongProxyMs: null, firstToLastDispatchMs: 0, renewalMs: null, submitToSelfEchoMs: null,
    httpToResponseMs: 3040, responseToAckMs: 28, totalMs: 3078 })
  expect(JSON.stringify(record.mock.calls)).not.toMatch(/private|reply|db\.example|secret/)
  expect(chatSendTimings.size).toBe(0)
})

it('keeps an older transport from overwriting the new dispatch and leaves a body error unknown', async () => {
  startChatSendTiming('one')
  let late!: (r: Response) => void
  const old = authBoundedFetch(url, init, () => new Promise<Response>(resolve => { late = resolve }))
  const error = new Error('private failure')
  const r = new Response('unused', { headers: { 'x-kong-proxy-latency': '2' } })
  vi.spyOn(r, 'clone').mockReturnValue(r)
  vi.spyOn(r, 'arrayBuffer').mockRejectedValue(error)
  await expect(authBoundedFetch(url, init, async () => r)).rejects.toBe(error)
  late(new Response('late', { headers: { 'x-kong-proxy-latency': '99' } }))
  await old
  finishChatSendTiming('one')
  expect(record.mock.calls[0]![0]).toMatchObject({ kongProxyMs: 2, headersToBodyMs: null, bodyToResponseMs: null, responseToAckMs: null })
})

it('keeps malformed and unrelated requests transparent', async () => {
  startChatSendTiming('one')
  const next = vi.fn(async () => new Response(null, { status: 204 }))
  await authBoundedFetch(url, { body: '{' }, next)
  await authBoundedFetch(url + '_other', init, next)
  expect(next).toHaveBeenCalledTimes(2)
  expect(chatSendTimings.get('one')?.http).toBeUndefined()
})

it('pairs the mounted sending state with success after ack, excluding failures and row changes', async ({ onTestFinished }) => {
  startChatSendTiming('one')
  const ui = createReactHarness()
  onTestFinished(() => ui.cleanup())
  await ui.render(<MessageSendStatus state="sending" messageId="one" />)
  await ui.render(<MessageSendStatus state="failed" messageId="one" />)
  await ui.render(<MessageSendStatus state="sent" messageId="one" />)
  await ui.render(<MessageSendStatus state="sending" messageId="one" />)
  await ui.render(<MessageSendStatus state="sent" messageId="other" />)
  expect(record).not.toHaveBeenCalled()
  await ui.render(<MessageSendStatus state="sending" messageId="one" />)
  finishChatSendTiming('one', true)
  await ui.render(<MessageSendStatus state="sent" messageId="one" />)
  await ui.render(<MessageSendStatus state="read" messageId="one" />)
  expect(record).toHaveBeenCalledTimes(2)
  expect(record.mock.calls[1]![0]).toEqual({ round: record.mock.calls[0]![0].round, submitToSendingCommitMs: expect.any(Number),
    sendingCommitSpanMs: expect.any(Number), ackToStatusOffMs: expect.any(Number) })
})

it('keeps credential waits and the recovered fetch separate without logging credentials', async () => {
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  startChatSendTiming('one')
  const token = 'fixture.' + Buffer.from(JSON.stringify({ role: 'authenticated' })).toString('base64url') + '.synthetic'
  setAccessTokenOwner({ usable: async value => { now = 11; return value }, rejected: async () => { now = 50; return 'fresh-fixture' } })
  const next = vi.fn()
    .mockImplementationOnce(async () => { now = 20; return new Response('expired', { status: 401 }) })
    .mockImplementationOnce(async () => { now = 90; return new Response('ok') })
  const result = await authBoundedFetch(url, { ...init, headers: { Authorization: 'Bearer ' + token } }, next)
  expect(await result.text()).toBe('ok')
  expect(next).toHaveBeenCalledTimes(2)
  finishChatSendTiming('one')
  expect(record.mock.calls[0]![0]).toMatchObject({ restToHttpMs: 11, firstToLastDispatchMs: 39, renewalMs: 30, dispatchToHeadersMs: 40 })
  expect(JSON.stringify(record.mock.calls)).not.toMatch(/fixture|Bearer|expired/)
})
