// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'
import { authBoundedFetch } from '@/lib/authBoundedFetch'
import { queryClient, replica } from '@/lib/replica'

afterEach(() => {
  queryClient.clear()
  vi.useRealTimers()
})

function fixture() {
  vi.useFakeTimers()
  const send = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response('[]'))
  const db = createGuguSupabaseClient({
    url: 'https://db.example.test', anonKey: 'anon', accessToken: async () => null,
    wrapFetch: () => (url, init) => authBoundedFetch(url, init, send),
  })
  return { send, db }
}

it('rejects the SDK retry at the transport boundary even if its aborted sleep resolves', async () => {
  const { send, db } = fixture()
  send.mockResolvedValueOnce(new Response('', { status: 503 }))
  const caller = new AbortController()
  const response = Promise.resolve(db.from('items').select().abortSignal(caller.signal))
  await vi.advanceTimersByTimeAsync(0)
  expect(send).toHaveBeenCalledOnce()
  caller.abort()
  await vi.advanceTimersByTimeAsync(1000)
  expect(send).toHaveBeenCalledOnce()
  expect((await response).error?.message).toContain('AbortError')
})

it('owns each read across await: losing A while B is observed cancels only A', async () => {
  const { send, db } = fixture()
  const pending = Promise.withResolvers<void>()
  send.mockImplementation(async () => { await pending.promise; return new Response('[]') })
  const items = replica({
    name: 'deferredItems', scope: 'device',
    networkRead: async (net, _owner, key: string) => {
      await Promise.resolve()
      return (await net.postgrest(db.from('items').select().eq('id', key))).data
    },
  })
  const stopA = items.hold('A'), stopB = items.hold('B')
  await vi.advanceTimersByTimeAsync(0)
  expect(send).toHaveBeenCalledTimes(2)
  stopA()
  expect(send.mock.calls.map(([url, init]) => [new URL(String(url)).searchParams.get('id'), init?.signal?.aborted]))
    .toEqual([['eq.A', true], ['eq.B', false]])
  pending.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(items.peekValue('B')).toEqual([])
  stopB()
})

it.each([true, false])('keeps SDK GET retry unless the query is cleared (clear=%s)', async clear => {
  const { send, db } = fixture()
  send.mockResolvedValueOnce(new Response('', { status: 520 }))
  const items = replica({
    name: 'retryItems', scope: 'device',
    networkRead: async net => (await net.postgrest(db.from('items').select())).data,
  })
  const reading = items.prefetch()
  await vi.advanceTimersByTimeAsync(0)
  expect(send).toHaveBeenCalledOnce()
  if (clear) queryClient.clear()
  await vi.advanceTimersByTimeAsync(1000)
  await reading
  expect(send).toHaveBeenCalledTimes(clear ? 1 : 2)
  if (!clear) {
    expect(new Headers(send.mock.calls[1]![1]?.headers).get('X-Retry-Count')).toBe('1')
    expect(items.peekValue()).toEqual([])
  }
})

it('does not turn a read RPC into a retryable GET', async () => {
  const { send, db } = fixture()
  send.mockResolvedValueOnce(new Response('', { status: 503 }))
  const posts = replica({
    name: 'itemsRpc', scope: 'device',
    networkRead: async net => (await net.postgrest(db.rpc('list_items'))).status,
  })
  const reading = posts.prefetch()
  await vi.advanceTimersByTimeAsync(8000)
  await reading
  expect(posts.peekValue()).toBe(503)
  expect(send.mock.calls.map(([, init]) => init?.method)).toEqual(['POST'])
})

it('an ordinary IPC read and its side effect finish after losing their last observer', async () => {
  const { send, db } = fixture()
  const ipc = Promise.withResolvers<string>()
  const local = replica({
    name: 'ipcLocal', scope: 'device',
    read: async () => {
      const value = await ipc.promise
      await db.from('items').insert({ value })
      return value
    },
  })
  const stop = local.hold()
  stop()
  ipc.resolve('saved')
  await vi.advanceTimersByTimeAsync(0)
  expect(send.mock.calls.map(([, init]) => init?.method)).toEqual(['POST'])
  expect(local.peekValue()).toBe('saved')
})
