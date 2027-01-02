import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createEgress } from '../../../packages/core/src/shared/egress'
import { onRateLimited } from '../../../packages/core/src/shared/rateRefusal'

// The configured backend, whatever the environment of the run says.
vi.mock('../../../packages/core/src/cloud/ownServer', () => ({ ownServer: () => ({ url: 'https://backend.invalid', anonKey: 'anon' }) }))

const URL_ = 'https://backend.invalid/rest/v1/rpc/send'
const body = (seconds: unknown) => ({ code: 'PT429', message: 'rate_limited', details: `Retry after ${seconds} seconds`, hint: null })
const refusal = (seconds: number) => Response.json(body(seconds), { status: 429 })

let told: number[]
let stop: () => void
const signInSignal = new AbortController().signal
beforeEach(() => {
  vi.useFakeTimers()
  told = []
  stop = onRateLimited((seconds) => told.push(seconds))
})
afterEach(() => { stop(); vi.useRealTimers() })

/** The real egress over a backend that answers in turn. */
function backend(...responses: Response[]) {
  const send = vi.fn(async (_input: unknown, _init: RequestInit) => responses.shift()!)
  const egress = createEgress({ name: 'test', fetch: send, webSocket: () => { throw new Error('none') }, classify: () => null })
  return { send, egress }
}

it('waits as long as asked and sends the same request again', async () => {
  const { send, egress } = backend(refusal(3), Response.json({ ok: true }))
  const answer = egress.fetch(URL_, { method: 'POST', signInSignal, body: '{"a":1}', headers: { authorization: 'Bearer first' } })
  await vi.advanceTimersByTimeAsync(2_999)
  expect(send).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1_001)
  expect((await answer).status).toBe(200)
  expect(send.mock.calls[1]![1]).toMatchObject({ body: '{"a":1}', headers: { authorization: 'Bearer first' } })
  expect(told).toEqual([])
})

it('gives up after three attempts, says so once and leaves the answer readable', async () => {
  const { send, egress } = backend(refusal(1), refusal(1), refusal(1))
  const answer = egress.fetch(URL_, { method: 'POST', body: '{}', signInSignal })
  await vi.advanceTimersByTimeAsync(5_000)
  expect(await (await answer).json()).toMatchObject({ code: 'PT429' })
  expect(send).toHaveBeenCalledTimes(3)
  expect(told).toEqual([1])
})

it.each([
  ['a long wait', URL_, refusal(45), [45]],
  ['a streamed body', URL_, refusal(1), [1]],
])('tells the person without sending again: %s', async (name, url, response, expected) => {
  const { send, egress } = backend(response)
  const payload = name === 'a streamed body' ? new ReadableStream() : '{}'
  expect((await egress.fetch(url, { method: 'POST', body: payload, signInSignal })).status).toBe(429)
  expect(send).toHaveBeenCalledTimes(1)
  expect(told).toEqual(expected)
})

it.each([
  ['no code', URL_, { ...body(1), code: undefined }],
  ['another code', URL_, { ...body(1), code: 'PT503' }],
  ['other words', URL_, { ...body(1), message: 'rate-limited' }],
  ['details that are not a string', URL_, { ...body(1), details: ['Retry after 1 seconds'] }],
  ['no seconds', URL_, body(0)],
  ['more seconds than the gate has', URL_, body(61)],
  ['not the Data API', 'https://backend.invalid/functions/v1/x', body(1)],
  ['another host', 'https://elsewhere.invalid/rest/v1/rpc/send', body(1)],
  ['the prefix further down the path', 'https://backend.invalid/other/rest/v1/rpc/send', body(1)],
])('is another 429 and left alone: %s', async (_name, url, answer) => {
  const { send, egress } = backend(Response.json(answer, { status: 429 }))
  const response = await egress.fetch(url, { method: 'POST', body: '{}', signInSignal })
  expect([response.status, await response.json()]).toEqual([429, JSON.parse(JSON.stringify(answer))])
  expect(send).toHaveBeenCalledTimes(1)
  expect(told).toEqual([])
})

it('does not send again a request that carries no sign-in', async () => {
  const { send, egress } = backend(refusal(1))
  expect((await egress.fetch(URL_, { method: 'POST', body: '{}' })).status).toBe(429)
  expect(send).toHaveBeenCalledTimes(1)
  expect(told).toEqual([1])
})
