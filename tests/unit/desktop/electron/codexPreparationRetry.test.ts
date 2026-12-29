import { afterEach, describe, expect, it, vi } from 'vitest'
import { retryCodexPreparation } from '../../../../packages/core/src/local/codex-initialize.mjs'

const routingTimeout = () => Object.assign(new Error('workspace routing discovery timed out'), { code: -32603 })
afterEach(() => vi.useRealTimers())

describe('Codex preparation retry boundaries', () => {
  it('recovers an account read after two native routing timeouts without restarting the process', async () => {
    const read = vi.fn().mockRejectedValueOnce(routingTimeout()).mockRejectedValueOnce(routingTimeout()).mockResolvedValue({ account: {} })
    const stop = vi.fn()
    const wait = vi.fn(async (_ms: number, _signal?: AbortSignal) => {})
    const onProgress = vi.fn()
    await expect(retryCodexPreparation(read, { retryAccountRouting: true, stop, wait, onProgress, random: () => 0 })).resolves.toEqual({ account: {} })
    expect(read).toHaveBeenCalledTimes(3)
    expect(stop).not.toHaveBeenCalled()
    expect(wait.mock.calls.map(([ms]) => ms)).toEqual([1_000, 2_000])
    expect(onProgress.mock.calls.filter(([value]) => value !== null).every(([value]) => value.phase === 'preparing')).toBe(true)
    expect(onProgress).toHaveBeenLastCalledWith(null)
  })

  it.each([
    Object.assign(new Error('another internal error'), { code: -32603 }),
    Object.assign(new Error('workspace routing discovery timed out'), { code: -32000 }),
    new Error('workspace routing discovery timed out'),
    Object.assign(new Error('Authentication required'), { code: -32000 }),
    Object.assign(new Error('workspace routing discovery unauthorized (401)'), { code: -32603 }),
    Object.assign(new Error('timed out waiting for state db backfill; status: running'), { code: -32603 }),
  ])('does not retry a different provider refusal: %s', async (error) => {
    const read = vi.fn().mockRejectedValue(error)
    const wait = vi.fn()
    await expect(retryCodexPreparation(read, { retryAccountRouting: true, wait })).rejects.toBe(error)
    expect(read).toHaveBeenCalledTimes(1)
    expect(wait).not.toHaveBeenCalled()
  })

  it('does not enable account retries outside the account gate', async () => {
    const error = routingTimeout()
    const start = vi.fn().mockRejectedValue(error)
    await expect(retryCodexPreparation(start)).rejects.toBe(error)
    expect(start).toHaveBeenCalledTimes(1)
  })

  it('keeps the existing backfill stop and retry behavior', async () => {
    const start = vi.fn().mockRejectedValueOnce(new Error('timed out waiting for state db backfill; status: running')).mockResolvedValue('ready')
    const stop = vi.fn(async () => {})
    const wait = vi.fn(async (_ms: number, _signal?: AbortSignal) => {})
    const onProgress = vi.fn()
    await expect(retryCodexPreparation(start, { stop, wait, onProgress })).resolves.toBe('ready')
    expect(stop).toHaveBeenCalledTimes(1)
    expect(wait).toHaveBeenCalledWith(5_000, undefined)
    expect(onProgress).toHaveBeenCalledWith(expect.objectContaining({ phase: 'history' }))
  })

  it('gives up with the last timeout after three reads, having paused between them', async () => {
    const error = routingTimeout()
    const read = vi.fn().mockRejectedValue(error)
    const wait = vi.fn(async (_ms: number, _signal?: AbortSignal) => {})
    const onProgress = vi.fn()
    await expect(retryCodexPreparation(read, { retryAccountRouting: true, wait, onProgress, random: () => 1 })).rejects.toBe(error)
    expect(read).toHaveBeenCalledTimes(3)
    expect(wait.mock.calls.map(([ms]) => ms)).toEqual([1_250, 2_500])
    expect(onProgress).toHaveBeenLastCalledWith(null)
  })

  it('cancels during backoff, clears preparation, and never starts another read', async () => {
    vi.useFakeTimers()
    const abort = new AbortController()
    const reason = new Error('session stopped')
    const read = vi.fn().mockRejectedValue(routingTimeout())
    const onProgress = vi.fn()
    const preparing = retryCodexPreparation(read, { retryAccountRouting: true, signal: abort.signal, onProgress })
    const rejected = expect(preparing).rejects.toBe(reason)
    await vi.advanceTimersByTimeAsync(0)
    abort.abort(reason)
    await rejected
    await vi.advanceTimersByTimeAsync(60_000)
    expect(read).toHaveBeenCalledTimes(1)
    expect(onProgress).toHaveBeenLastCalledWith(null)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not admit a late successful read after its owner cancelled', async () => {
    const abort = new AbortController()
    const reason = new Error('archived')
    const read = vi.fn(async () => { abort.abort(reason); return 'late result' })
    await expect(retryCodexPreparation(read, { signal: abort.signal })).rejects.toBe(reason)
    expect(read).toHaveBeenCalledTimes(1)
  })
})
