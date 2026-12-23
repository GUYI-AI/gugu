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
    let engines = [usage('2026-12-14', 100), usage('2026-12-15', 50), usage('2026-12-15', 31, 'claude')]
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
    engines = [usage('2026-12-14', 0), usage('2026-12-15', 9, 'codex')]
    now = new Date(2026, 11, 21, 23, 35).getTime()
    expect(await sync()).toBe('partial')
    expect(rows.get('2026-12-14antigravity')?.input_tokens).toBe(100)
    expect(rows.get('2026-12-15antigravity')?.input_tokens).toBe(50)
    expect(rows.has('2026-12-15claude')).toBe(false)
    expect(rows.get('2026-12-15codex')?.input_tokens).toBe(9)
    expect(state.retryFrom).toBe('2026-12-14')
    now = new Date(2026, 11, 23, 0, 10).getTime()
    incomplete = false
    engines = [usage('2026-12-14', 60)]
    expect(await start()({ force: true })).toBe('synced')
    expect(snapshot).toHaveBeenLastCalledWith({ from: '2026-12-14', to: '2026-12-23' })
    expect(rows.get('2026-12-14antigravity')?.input_tokens).toBe(60)
    expect(rows.has('2026-12-15antigravity')).toBe(false)
    expect(state.retryFrom).toBeUndefined()
    expect(JSON.stringify([...rows.values()])).not.toMatch(/incompleteEngines|retryFrom/)
  })
})
