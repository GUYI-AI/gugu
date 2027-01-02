import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { backendFetch, onRateLimited } from '../../../packages/core/src/shared/backendFetch'

const URL_ = 'https://backend.invalid/rest/v1/rpc/send'
const refusal = (seconds: number) => Response.json(
  { code: 'PT429', message: 'rate_limited', details: `Retry after ${seconds} seconds`, hint: null }, { status: 429 })

let told: number[]
let stop: () => void
beforeEach(() => { vi.useFakeTimers(); told = []; stop = onRateLimited((seconds) => told.push(seconds)) })
afterEach(() => { stop(); vi.useRealTimers() })

function answers(...responses: Response[]) {
  return vi.fn<typeof globalThis.fetch>(async () => responses.shift()!)
}

it('waits as long as asked and sends the same request again', async () => {
  const send = answers(refusal(3), Response.json({ ok: true }))
  const answer = backendFetch(send)(URL_, { method: 'POST', body: '{"a":1}' })
  await vi.advanceTimersByTimeAsync(2_999)
  expect(send).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1_001)
  expect((await answer).status).toBe(200)
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
  expect(told).toEqual([])
})

it('gives up after three attempts, says so once and leaves the answer readable', async () => {
  const send = answers(refusal(1), refusal(1), refusal(1))
  const answer = backendFetch(send)(URL_, { method: 'POST', body: '{}' })
  await vi.advanceTimersByTimeAsync(5_000)
  const response = await answer
  expect(send).toHaveBeenCalledTimes(3)
  expect(await response.json()).toMatchObject({ code: 'PT429' })
  expect(told).toEqual([1])
})

it.each([
  ['a long wait', refusal(45), '{}' as BodyInit, [45]],
  ['a streamed body', refusal(1), new ReadableStream(), [1]],
  ['another 429', Response.json({ error: { code: 'rate_limited' } }, { status: 429, headers: { 'retry-after': '1' } }), '{}', []],
])('does not send again: %s', async (_name, response, body, expected) => {
  const send = answers(response)
  expect((await backendFetch(send)(URL_, { method: 'POST', body })).status).toBe(429)
  expect(send).toHaveBeenCalledTimes(1)
  expect(told).toEqual(expected)
})

it('stops waiting when the caller gives up', async () => {
  const send = answers(refusal(5))
  const caller = new AbortController()
  const answer = expect(backendFetch(send)(URL_, { method: 'POST', body: '{}', signal: caller.signal })).rejects.toThrow('left')
  await vi.advanceTimersByTimeAsync(100)
  caller.abort(new Error('left'))
  await answer
  expect(send).toHaveBeenCalledTimes(1)
})
