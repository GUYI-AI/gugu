import type { SupabaseClient } from '@supabase/supabase-js'
import type { UsageWriteScope } from '../shared/usage/dailyUsage'
import type { UsageDailyRow } from '../shared/usage/rows'

export type UsageRowsClient = Pick<SupabaseClient, 'from'>

function fail(error: { message: string } | null): never {
  throw new Error(error?.message ?? 'unknown error')
}

const UPSERT_CHUNK = 500
const READ_PAGE = 500

type PriorUsage = Pick<UsageDailyRow, 'day' | 'engine'> & Partial<Pick<UsageDailyRow,
  'input_tokens' | 'output_tokens' | 'cache_read_tokens' | 'cache_write_tokens'>>

async function existingRows(client: UsageRowsClient, deviceId: string, from: string, to: string, counters: boolean) {
  // 分页取:PostgREST 每次最多回 max-rows 行,首次同步 400 天 × 几家引擎会超过它;一次取完会静默截断,
  // 截掉的那部分陈旧行就永远删不掉。
  const existing: PriorUsage[] = []
  for (let offset = 0; ; offset += READ_PAGE) {
    const table = client.from('usage_daily')
    const query = counters
      ? table.select('day, engine, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens')
      : table.select('day, engine')
    const { data, error } = await query
      .eq('device_id', deviceId)
      .gte('day', from)
      .lte('day', to)
      .order('day')
      .order('engine')
      .range(offset, offset + READ_PAGE - 1)
    if (error) fail(error)
    existing.push(...(data ?? []))
    if (!data || data.length < READ_PAGE) break
  }
  return existing
}

/** 正常快照仍按设备整体替换。缺日志时仅保护该引擎已有的计数,其他引擎照常同步。 */
export async function replaceUsageDeviceRows(client: UsageRowsClient, rows: UsageDailyRow[], deviceId: string,
  from: string, to: string, scope: UsageWriteScope = {}): Promise<void> {
  const key = (r: PriorUsage) => `${r.day}|${r.engine}`
  const partial = new Set(scope.incompleteEngines)
  const { replay } = scope
  const inScope = (r: PriorUsage) => !replay || r.day >= (replay.fromByEngine.get(r.engine) ?? replay.before)
  const prior = partial.size ? await existingRows(client, deviceId, from, to, true) : undefined
  let updates = replay ? rows.filter(inScope) : rows
  if (prior) {
    const previous = new Map(prior.filter(r => partial.has(r.engine)).map(r => [key(r), r]))
    // 缺一部分时不拼接新旧桶。整行保留,直到一次完整重算能够确认下调。
    updates = updates.filter(row => {
      const old = previous.get(key(row))
      return !old || (row.input_tokens >= Number(old.input_tokens) && row.output_tokens >= Number(old.output_tokens)
        && row.cache_read_tokens >= Number(old.cache_read_tokens) && row.cache_write_tokens >= Number(old.cache_write_tokens))
    })
  }
  for (let i = 0; i < updates.length; i += UPSERT_CHUNK) {
    const { error } = await client
      .from('usage_daily')
      .upsert(updates.slice(i, i + UPSERT_CHUNK), { onConflict: 'user_id,device_id,day,engine' })
    if (error) fail(error)
  }
  const keep = new Set(rows.map(key))
  const existing = prior ?? await existingRows(client, deviceId, from, to, false)
  const stale = existing.filter(r => inScope(r) && !partial.has(r.engine) && !keep.has(key(r)))
  for (const r of stale) {
    const { error: delError } = await client
      .from('usage_daily')
      .delete()
      .eq('device_id', deviceId)
      .eq('day', r.day)
      .eq('engine', r.engine)
    if (delError) fail(delError)
  }
}
