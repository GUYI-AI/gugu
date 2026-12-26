import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LocalUsageSnapshot } from '@gugu/core/shared/usage/dailyUsage'
import { USAGE_FIRST_DELAY_MS, USAGE_SYNC_INTERVAL_MS } from '@gugu/core/shared/usage/sync'

const cloud = vi.hoisted(() => ({ replace: vi.fn() }))
const disk = vi.hoisted(() => ({ before: undefined as undefined | (() => Promise<void>) }))
vi.mock('node:fs/promises', async original => {
  const real = await original<typeof import('node:fs/promises')>()
  return { ...real, writeFile: async (...args: Parameters<typeof real.writeFile>) => { await disk.before?.(); return real.writeFile(...args) } }
})
vi.mock('@gugu/core/cloud/usageDaily', () => ({ replaceUsageDeviceRows: (...args: unknown[]) => cloud.replace(...args) }))
import { startServerUsageSync } from '../../../../apps/desktop/electron/server/usage-sync'

describe('headless device usage sync', () => {
  let dir: string
  let stop: (() => void) | undefined
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'gugu-usage-1351-'))
    disk.before = undefined
    // The checkpoint is written for real, which fake timers cannot advance.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    vi.setSystemTime(new Date('2026-11-02T12:00:00Z'))
    cloud.replace.mockReset().mockResolvedValue(undefined)
  })
  afterEach(() => { stop?.(); vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }) })
  function setup() {
    const requests: Array<{ from: string; to: string }> = []
    const snapshot = vi.fn(async (request: { from: string; to: string }): Promise<LocalUsageSnapshot> => {
      requests.push(request)
      return { ...request, engines: [], device: [] }
    })
    const options = { userData: dir, identity: async () => ({ userId: 'owner', deviceId: 'server-install' }), snapshot, client: {} as never, report: vi.fn() }
    stop = startServerUsageSync(options)
    return { options, requests, snapshot }
  }
  /** Let the real disk work go on until `done`. Bounded by time, not by turns of the loop: a busy machine takes more turns
   * than any count chosen here. `performance` is not faked. */
  const until = async (done: () => boolean) => {
    const end = performance.now() + 10_000
    while (!done() && performance.now() < end) await new Promise(resolve => setImmediate(resolve))
  }
  /** Wait until this many rounds have reported: a round reports once its checkpoint is written. */
  const reported = async (report: ReturnType<typeof setup>['options']['report'], rounds: number) => {
    await until(() => report.mock.calls.length >= rounds)
    expect(report).toHaveBeenCalledTimes(rounds)
  }
  const span = (r: { from: string; to: string }) => Math.round((Date.parse(r.to) - Date.parse(r.from)) / 86_400_000) + 1

  it('starts without a renderer, syncs full history then recent eight days every 30 minutes', async () => {
    const { requests, options } = setup()
    await vi.advanceTimersByTimeAsync(USAGE_FIRST_DELAY_MS - 1)
    expect(requests).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(requests.map(span)).toEqual([400])
    await reported(options.report, 1)
    await vi.advanceTimersByTimeAsync(USAGE_SYNC_INTERVAL_MS - USAGE_FIRST_DELAY_MS)
    expect(requests.map(span)).toEqual([400, 8])
    expect(cloud.replace.mock.calls.every(call => call[2] === 'server-install')).toBe(true)
  })
  it('persists the full-history checkpoint across server restarts', async () => {
    const { options, requests } = setup()
    await vi.advanceTimersByTimeAsync(USAGE_FIRST_DELAY_MS)
    await reported(options.report, 1)
    expect(JSON.parse(readFileSync(join(dir, 'usage-sync.json'), 'utf8')).state.shape).toBe(2)
    stop!()
    await vi.advanceTimersByTimeAsync(USAGE_SYNC_INTERVAL_MS)
    stop = startServerUsageSync(options)
    await vi.advanceTimersByTimeAsync(USAGE_FIRST_DELAY_MS)
    expect(requests.map(span)).toEqual([400, 8])
  })
  it('retries the full range after a cloud failure; failure does not record success', async () => {
    cloud.replace.mockRejectedValueOnce(new Error('offline'))
    const { requests, options } = setup()
    await vi.advanceTimersByTimeAsync(USAGE_FIRST_DELAY_MS)
    expect(options.report).toHaveBeenCalledWith('failed', expect.any(Error))
    expect(() => readFileSync(join(dir, 'usage-sync.json'))).toThrow()
    await vi.advanceTimersByTimeAsync(USAGE_SYNC_INTERVAL_MS)
    expect(requests.map(span)).toEqual([400, 400])
  })
  it('does not overlap a scan still running at the next scheduled tick', async () => {
    const { snapshot } = setup()
    let finish!: (snapshot: LocalUsageSnapshot) => void
    snapshot.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await vi.advanceTimersByTimeAsync(USAGE_SYNC_INTERVAL_MS * 2)
    expect(snapshot).toHaveBeenCalledTimes(1)
    finish({ from: '2025-09-29', to: '2026-11-02', engines: [], device: [] })
    await vi.advanceTimersByTimeAsync(0)
    expect(cloud.replace).toHaveBeenCalledTimes(1)
  })
  it('stopping during a scan prevents late uploads and cancels all future ticks', async () => {
    const { snapshot } = setup()
    let finish!: (snapshot: LocalUsageSnapshot) => void
    snapshot.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await vi.advanceTimersByTimeAsync(USAGE_FIRST_DELAY_MS)
    stop!()
    finish({ from: '2025-09-29', to: '2026-11-02', engines: [], device: [] })
    await vi.advanceTimersByTimeAsync(USAGE_SYNC_INTERVAL_MS * 2)
    expect(snapshot).toHaveBeenCalledTimes(1)
    expect(cloud.replace).not.toHaveBeenCalled()
  })
  it('reports an unavailable identity and leaves local/cloud data untouched', async () => {
    const { options, snapshot } = setup()
    stop!()
    stop = startServerUsageSync({ ...options, identity: async () => null })
    await vi.advanceTimersByTimeAsync(USAGE_FIRST_DELAY_MS)
    expect(options.report).toHaveBeenCalledWith('unsupported')
    expect(snapshot).not.toHaveBeenCalled()
    expect(cloud.replace).not.toHaveBeenCalled()
  })
  it('a different account/device receives its own full checkpoint', async () => {
    const { options, requests } = setup()
    await vi.advanceTimersByTimeAsync(USAGE_FIRST_DELAY_MS)
    await reported(options.report, 1)
    stop!()
    stop = startServerUsageSync({ ...options, identity: async () => ({ userId: 'other-owner', deviceId: 'other-install' }) })
    await vi.advanceTimersByTimeAsync(USAGE_FIRST_DELAY_MS)
    expect(requests.map(span)).toEqual([400, 400])
  })

  it('goes on while the checkpoint is slow to write, and the next round reads what this one wrote', async () => {
    let finish: (() => void) | undefined
    disk.before = () => new Promise(resolve => { finish = resolve })
    const { options, requests } = setup()
    await vi.advanceTimersByTimeAsync(USAGE_FIRST_DELAY_MS)
    await until(() => !!finish)
    await vi.advanceTimersByTimeAsync(USAGE_SYNC_INTERVAL_MS * 2)
    expect(options.report).not.toHaveBeenCalled() // Not done until it is written.
    expect(requests.map(span)).toEqual([400]) // No second round beside it.
    disk.before = undefined
    finish!()
    await reported(options.report, 3) // The two ticks meanwhile waited for the same round.
    expect(readdirSync(dir)).toEqual(['usage-sync.json'])
    if (process.platform !== 'win32') expect(statSync(join(dir, 'usage-sync.json')).mode & 0o777).toBe(0o600)
    await vi.advanceTimersByTimeAsync(USAGE_SYNC_INTERVAL_MS)
    expect(requests.map(span)).toEqual([400, 8])
  })
  it('reports a checkpoint that cannot be written, and the next round starts from the last one written', async () => {
    const full = new Error('fixture full disk')
    disk.before = () => Promise.reject(full)
    const { options, requests } = setup()
    await vi.advanceTimersByTimeAsync(USAGE_FIRST_DELAY_MS)
    await reported(options.report, 1)
    expect(options.report).toHaveBeenCalledWith('failed', full)
    disk.before = undefined
    await vi.advanceTimersByTimeAsync(USAGE_SYNC_INTERVAL_MS)
    await reported(options.report, 2)
    expect(options.report).toHaveBeenLastCalledWith('synced')
    expect(requests.map(span)).toEqual([400, 400])
  })
})
