import { describe, expect, it, vi } from 'vitest'
import { replaceUsageDeviceRows, type UsageRowsClient } from '@gugu/core/cloud/usageDaily'
import type { EngineDailyUsage } from '@gugu/core/shared/usage/dailyUsage'
import type { UsageDailyRow } from '@gugu/core/shared/usage/rows'
import { createUsageSync, type UsageSyncState } from '@gugu/core/shared/usage/sync'

function usage(day: string, inputTokens: number, engine = 'antigravity'): EngineDailyUsage {
  return { day, engine, sessions: 1, runSeconds: 10, inputTokens, outputTokens: 0, cacheReadTokens: 0,
    cacheWriteTokens: 0, hours: [], models: { unknown: inputTokens }, byokModels: {}, guguModels: {} }
}

// Exercise the production paging, upsert and stale-row delete decisions against a single device.
function receiver() {
  const rows = new Map<string, UsageDailyRow>()
  const client = {
    from() {
      let start = '', end = '', day = ''
      return {
        async upsert(batch: UsageDailyRow[]) {
          for (const row of batch) rows.set(row.day + row.engine, row)
          return { error: null }
        },
        select() { return this },
        order() { return this },
        gte(_: string, value: string) { start = value; return this },
        lte(_: string, value: string) { end = value; return this },
        eq(key: string, value: string) { expect([key, value]).toEqual(['device_id', 'd']); return this },
        async range(lo: number, hi: number) {
          const data = [...rows.values()].filter(row => row.day >= start && row.day <= end)
          return { data: data.slice(lo, hi + 1), error: null }
        },
        delete() {
          return {
            eq(key: string, value: string) {
              if (key === 'day') day = value
              if (key === 'engine') rows.delete(day + value)
              return this
            },
          }
        },
      }
    },
  } as unknown as UsageRowsClient
  return { rows, client }
}

describe('usage snapshot recovery', () => {
  it('protects both lower and absent rows, then repairs the day outside the rolling window after restart', async () => {
    const { rows, client } = receiver()
    let now = new Date(2026, 11, 15, 12).getTime()
    let state: UsageSyncState = {}
    let incomplete = false
    let engines = [usage('2026-12-14', 100), usage('2026-12-14', 28, 'codex'), usage('2026-12-14', 48, 'claude'), usage('2026-12-15', 50), usage('2026-12-15', 31, 'claude')]
    const snapshot = vi.fn(async ({ from, to }: { from: string; to: string }) => ({
      from, to, engines: engines.filter(e => e.day >= from && e.day <= to), device: [],
      incompleteEngines: incomplete ? ['antigravity'] : undefined,
    }))
    const start = () => createUsageSync({
      identity: async () => ({ userId: 'u', deviceId: 'd' }),
      readState: () => state, writeState: (_, next) => { state = structuredClone(next) },
      now: () => now, snapshot, replaceRows: (...args) => replaceUsageDeviceRows(client, ...args),
    })
    const sync = start()
    expect(await sync()).toBe('synced')
    incomplete = true
    engines = [usage('2026-12-14', 0), usage('2026-12-14', 28, 'codex'), usage('2026-12-14', 48, 'claude'), usage('2026-12-15', 9, 'codex')]
    now = new Date(2026, 11, 21, 23, 35).getTime()
    expect(await sync()).toBe('partial')
    expect(rows.get('2026-12-14antigravity')?.input_tokens).toBe(100)
    expect(rows.get('2026-12-15antigravity')?.input_tokens).toBe(50)
    expect(rows.has('2026-12-15claude')).toBe(false)
    expect(rows.get('2026-12-15codex')?.input_tokens).toBe(9)
    expect(state.retryDays).toEqual({ antigravity: '2026-12-14' })
    now = new Date(2026, 11, 23, 0, 10).getTime()
    incomplete = false
    // Only Antigravity is being repaired on the 14th. The other two logs are temporarily unavailable.
    engines = [usage('2026-12-14', 60), usage('2026-12-14', 0, 'codex'), usage('2026-12-23', 7, 'claude')]
    expect(await start()({ force: true })).toBe('synced')
    expect(snapshot).toHaveBeenLastCalledWith({ from: '2026-12-14', to: '2026-12-23' })
    expect(rows.get('2026-12-14antigravity')?.input_tokens).toBe(60)
    expect(rows.has('2026-12-15antigravity')).toBe(false)
    expect(rows.get('2026-12-14codex')?.input_tokens).toBe(28)
    expect(rows.get('2026-12-14claude')?.input_tokens).toBe(48)
    expect(rows.get('2026-12-23claude')?.input_tokens).toBe(7)
    expect(state.retryDays).toBeUndefined()
    expect(JSON.stringify([...rows.values()])).not.toMatch(/incompleteEngines|retryDays|fromByEngine/)
  })

  it('recovers each engine from its own first incomplete day while another remains unavailable', async () => {
    const { rows, client } = receiver()
    const first = '2026-12-12'
    const second = '2026-12-14'
    const today = '2026-12-23'
    let state: UsageSyncState = {}
    let incomplete: string[] = []
    let engines = [usage(first, 100), usage(first, 80, 'opencode'), usage(second, 90, 'opencode')]
    const sync = createUsageSync({
      identity: async () => ({ userId: 'u', deviceId: 'd' }),
      readState: () => state, writeState: (_, next) => { state = structuredClone(next) },
      now: () => new Date(2026, 11, 23, 12).getTime(),
      snapshot: async ({ from, to }) => ({
        from, to, engines: engines.filter(e => e.day >= from), device: [], incompleteEngines: incomplete,
      }),
      replaceRows: (...args) => replaceUsageDeviceRows(client, ...args),
    })
    const run = () => sync({ force: true })
    expect(await run()).toBe('synced')
    state.retryDays = { antigravity: first }
    incomplete = ['opencode']
    engines = [usage(first, 50), usage(today, 4, 'codex')]
    expect(await run()).toBe('partial')
    expect(rows.get(first + 'antigravity')?.input_tokens).toBe(50)
    expect(rows.get(first + 'opencode')?.input_tokens).toBe(80)
    expect(state.retryDays).toEqual({ opencode: '2026-12-16' })
    state.retryDays = { antigravity: first, opencode: second }
    incomplete = ['antigravity']
    engines = [usage(second, 40, 'opencode'), usage(today, 6, 'codex')]
    expect(await run()).toBe('partial')
    expect(rows.get(first + 'antigravity')?.input_tokens).toBe(50)
    expect(rows.get(first + 'opencode')?.input_tokens).toBe(80)
    expect(rows.get(second + 'opencode')?.input_tokens).toBe(40)
    expect(state.retryDays).toEqual({ antigravity: first })
    expect(rows.get(today + 'codex')?.input_tokens).toBe(6)
    incomplete = []
    expect(await run()).toBe('synced')
    expect(rows.has(first + 'antigravity')).toBe(false)
    expect(rows.get(second + 'opencode')?.input_tokens).toBe(40)
    expect(state.retryDays).toBeUndefined()
  })
})
