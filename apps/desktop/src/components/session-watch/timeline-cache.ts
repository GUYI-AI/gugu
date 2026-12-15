import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { RecordCursor, Settlement } from '@gugu/session-core/session-record/contract'
import type { AgentWatchTimeline } from './agent-watch-store'
import { emptyAgentWatchTimeline } from './agent-watch-store'
import { getAgentWatchStore, TIMELINE_ENTRY_BYTES, TIMELINE_KEY_BYTES, TIMELINE_KEY_PREFIX, type LocalRow } from '@renderer/lib/remote-sessions/local-store'
import { createSelectStore, patch, type Readable, type SelectStore } from '@/lib/selectStore'
import { onAccountChange } from '@/lib/replica'

/**
 * 手机上「上次看到哪儿了」的本地留存。
 *
 * owner 2026-09-08 拍板要第一版（「赞同，并且支持信息存储可能更重要」）：进一条会话以前
 * **每次**都要等机器把整份快照送过来才有东西看，首屏永远是「正在读取时间线…」。
 * 2026-09-09 他指出第一版存得远远不够 ——「手机上应该有个数据库，把这些信息和消息存储起来，
 * 这样就不至于每次都要去请求了」。第一版是 5 条会话 × 每条 12 轮、512KB 封顶的
 * `localStorage` 底稿，于是往上一翻、切到第六条会话，照样回源。现在整份搬到 IndexedDB
 * （见 `local-store.ts`），按字节保留最近的轮；超限的整条可从宿主重读。
 *
 * 两层，各管一件事：
 *   ① 内存 —— 同一次开着 App 的来回切页，同步命中，第一帧就有东西，连一次 await 都不等。
 *   ② IndexedDB —— **跨重启**。异步，所以进页时先用内存那份画，同时发起一次异步读补画。
 *
 * ⚠️ 留存**不是事实源**：画出来之后立刻拿游标去对账（订阅时带着它，机器发现世代不对会
 * 直接回一份新快照）。所以这里存的旧内容最多只在屏幕上停留到第一次对账，
 * ❌ 不存在「一直看着一份过期的时间线」那种状态。
 * ⚠️ 结算（审批/提问卡）**与游标一起存**：游标说的是「这一刻之前的我都有了」，对账只补游标之后
 *    变过的结算（timeline.ts `batchAfter`）。以前存游标不存结算，再进来时拿这个游标去对账，
 *    一条游标之前就在等人答的提问永远补不回来 —— 页头写着「在等你回答」，卡片却没了（2026-10-02 真机）。
 *    昨天那条待答若早已失效，失效那一步发生在游标之后，对账时照样补进来；对账前那一瞬点下去，
 *    宿主按 CAS 回 already_resolved 并带回真值（applyLocalSettlement）。
 */

// This cache is only a warm start. Do not load legacy rows: the old byte estimate did not cap the persisted row.
const RESUMABLE_CACHE_VERSION = 2
const encoder = new TextEncoder()

type TimelineCacheKey = { deviceId: string; sessionId: string }

type CachedEntry = {
  key: string
  version?: number
  savedAt: number
  cursor: RecordCursor
  turns: TranscriptTurn[]
  /** 游标那一刻的全部结算。游标只能和它覆盖到的数据一起存(见文件头)。 */
  settlements: Record<string, Settlement>
  /** 游标那一刻的排队提示(同上:队列一变游标就前进)。 */
  queuedPrompts?: AgentWatchTimeline['queuedPrompts']
  hasOlder: boolean
  bytes: number
}

function keyOf(key: TimelineCacheKey): string {
  return `${TIMELINE_KEY_PREFIX}${key.deviceId}:${key.sessionId}`
}

const memory = new Map<string, CachedEntry>()
const writing = new Map<string, symbol>()
let cacheRevision = 0
let diskReadsDisabled = false

function toTimeline(entry: CachedEntry): AgentWatchTimeline {
  return {
    ...emptyAgentWatchTimeline(),
    cursor: entry.version === RESUMABLE_CACHE_VERSION ? entry.cursor : null,
    turns: entry.turns,
    hasOlder: entry.hasOlder,
    settlements: entry.settlements,
    queuedPrompts: entry.queuedPrompts ?? []
  }
}

/** 形状不对的行直接丢：留存是可再生的，❌ 不为它做迁移，也 ❌ 不让它把整份读崩。 */
function asEntry(row: LocalRow | null): CachedEntry | null {
  if (!row) return null
  const e = row as Partial<CachedEntry>
  // 没有结算的是旧版存的行:它的游标盖不住结算,拿它对账正是卡片丢失的那条路 ⇒ 当没有,整份拉。
  if (e.version !== RESUMABLE_CACHE_VERSION || typeof e.key !== 'string' || !Array.isArray(e.turns) || !e.cursor || !e.settlements) return null
  return {
    key: e.key,
    version: e.version,
    savedAt: typeof e.savedAt === 'number' ? e.savedAt : 0,
    cursor: e.cursor,
    turns: e.turns,
    settlements: e.settlements,
    ...(Array.isArray(e.queuedPrompts) ? { queuedPrompts: e.queuedPrompts } : {}),
    hasOlder: e.hasOlder === true,
    bytes: typeof e.bytes === 'number' ? e.bytes : 0
  }
}

/**
 * 同步取：只看内存。
 *
 * 进页第一帧要的就是"立刻有东西"，为它 await 一次 IndexedDB 等于把第一帧推到下一个宏任务 ——
 * 跨重启那一份由 `hydrateCachedTimeline` 补。
 */
function readCachedTimeline(key: TimelineCacheKey): AgentWatchTimeline | null {
  const entry = memory.get(keyOf(key))
  return entry ? toTimeline(entry) : null
}

/**
 * 异步取：App 冷启动后第一眼不该是空页，这一层负责那一眼。
 *
 * 读不出来一律当作没有 —— 本地库坏了只是回到「每次都请求」，❌ 不该让看会话这件事失败。
 */
export async function hydrateCachedTimeline(key: TimelineCacheKey): Promise<AgentWatchTimeline | null> {
  const id = keyOf(key)
  const cached = memory.get(id)
  if (cached) return toTimeline(cached)
  try {
    if (diskReadsDisabled || writing.has(id)) return null
    const revision = cacheRevision
    const store = await getAgentWatchStore()
    const stored = await store.read('timeline', id)
    if (diskReadsDisabled || revision !== cacheRevision || writing.has(id)) {
      const latest = memory.get(id)
      return latest ? toTimeline(latest) : null
    }
    const entry = memory.get(id) ?? asEntry(stored)
    if (!entry) return null
    memory.set(id, entry)
    return toTimeline(entry)
  } catch {
    return null
  }
}

/**
 * 存。内存同步落，库异步落 —— 调用方在流式更新里按 1.5 秒防抖调它。
 *
 * 单条超上限时**从头砍**（丢最早的轮），并如实把 `hasOlder` 置真：
 * ❌ 不把裁剪说成「这就是全部」，那会让界面收起"加载更早"的入口，用户再也翻不上去。
 * 各轮大小只量一次:每丢一轮就整份 `JSON.stringify` 一次,超限时一次写要 40 多 ms。
 */
export function writeCachedTimeline(key: TimelineCacheKey, timeline: AgentWatchTimeline): void {
  const id = keyOf(key)
  if (!timeline.cursor) return
  if (encoder.encode(JSON.stringify(id)).byteLength > TIMELINE_KEY_BYTES) return
  const savedAt = Date.now()
  // A truncated empty snapshot has no first turn from which the older-page path can resume. Use the host instead.
  const serialized = timeline.hasOlder && !timeline.turns.length ? null : boundedEntry(id, savedAt, timeline)
  const entry = serialized ? JSON.parse(serialized) as CachedEntry : null
  cacheRevision++
  memory.delete(id)
  if (entry) {
    memory.set(id, entry)
    // Keep the warm-start memory bounded too; evict older entries before newer ones.
    let bytes = 0
    for (const [key, value] of [...memory].reverse()) {
      bytes += value.bytes
      if (bytes > 64 * 1024 * 1024) memory.delete(key)
    }
  }
  const token = Symbol()
  writing.set(id, token)
  void persist(id, savedAt, serialized, token)
}

function boundedEntry(id: string, savedAt: number, timeline: AgentWatchTimeline): string | null {
  try {
    // The conservative bytes field and false boolean account for the largest wrapper. Empty [] already includes brackets.
    const entry: CachedEntry = {
      key: id, version: RESUMABLE_CACHE_VERSION, savedAt, cursor: timeline.cursor!,
      turns: [], settlements: { ...timeline.settlements }, queuedPrompts: [...timeline.queuedPrompts],
      hasOlder: false, bytes: TIMELINE_ENTRY_BYTES
    }
    let bytes = jsonBytes(entry)
    if (bytes > TIMELINE_ENTRY_BYTES) return null
    let start = timeline.turns.length
    while (start > 0) {
      const size = jsonBytes(timeline.turns[start - 1]) + (start < timeline.turns.length ? 1 : 0)
      if (bytes + size > TIMELINE_ENTRY_BYTES) {
        if (start === timeline.turns.length) return null
        break
      }
      bytes += size
      start--
    }
    const serialized = JSON.stringify({
      ...entry, turns: timeline.turns.slice(start), hasOlder: timeline.hasOlder || start > 0, bytes
    })
    return encoder.encode(serialized).byteLength <= TIMELINE_ENTRY_BYTES ? serialized : null
  } catch {
    return null
  }
}

function jsonBytes(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).byteLength
}

async function persist(id: string, savedAt: number, serialized: string | null, token: symbol): Promise<void> {
  try {
    const store = await getAgentWatchStore()
    if (writing.get(id) !== token) return
    // The IDB row is detached from both the stream and memory readers, and is exactly what was sized.
    const row = serialized ? JSON.parse(serialized) as CachedEntry : null
    await store.writeTimeline({ key: id, savedAt, row })
  } catch {
    // Do not revive an older disk row if the cache could not remove it. Use host reads for this process.
    if (!serialized) diskReadsDisabled = true
  } finally {
    if (writing.get(id) === token) writing.delete(id)
  }
}

/**
 * 只丢掉进程内那一层，库里那份留着 —— **冷启动就是这个形状**。账号换了(或登出)也走这里:内存里那几份是上一个人的。
 *
 * 测试用：跨重启这条路只有把内存清掉才量得到，否则每次都命中内存层，
 * 库里存没存下来根本判不出来。
 */
export function forgetInMemoryTimelines(): void {
  memory.clear()
  writing.clear()
  cacheRevision++
  if (Object.keys(streams.get()).length > 0) streams.set({})
}
onAccountChange(() => forgetInMemoryTimelines())

// ── a session's live stream state (the stream engine's own state, @@@client-state-model §1) ──────────────────────────

/**
 * 和那台机器的链路。
 *  · connecting —— 正在(重新)快照 + 订阅;
 *  · ok —— 订阅上了,窗口通着;
 *  · lost —— 读不出来 / 补缺口失败 / 窗口断了。
 */
export type TimelineLink = 'connecting' | 'ok' | 'lost'
export type AgentWatchPhase = 'loading' | 'ready' | 'error'

export type SessionStreamState = {
  timeline: AgentWatchTimeline
  phase: AgentWatchPhase
  link: TimelineLink
  error: string | null
  errorCode: string | null
  waitingForRecord: boolean
}

/**
 * Each session stream's live state, keyed per session: absent = not read in this run (first frame from the cache above);
 * present with an empty timeline = read, empty. Owner: the signed-in account (cleared on sign-out / account switch).
 */
const streams = createSelectStore<Readonly<Record<string, SessionStreamState>>>({})
export const sessionStreams: Readable<Readonly<Record<string, SessionStreamState>>> = streams

export const sessionStreamKey = (key: TimelineCacheKey) => `${key.deviceId}\u0000${key.sessionId}`

export function initialSessionStream(key: TimelineCacheKey | null): SessionStreamState {
  const cached = key ? readCachedTimeline(key) : null
  return { timeline: cached ?? emptyAgentWatchTimeline(), phase: cached ? 'ready' : 'loading', link: 'connecting', error: null, errorCode: null, waitingForRecord: false }
}

/** The fields one step of a stream changes, written together (one notify); fields that did not change write nothing. */
type StreamWrite<S> = Partial<S> | ((current: S) => Partial<S>)
function writeStream<S extends object>(store: SelectStore<Readonly<Record<string, S>>>, id: string, initial: () => S, fields: StreamWrite<S>): void {
  const current = store.get()[id] ?? initial()
  const next = typeof fields === 'function' ? fields(current) : fields
  if ((Object.keys(next) as (keyof S)[]).some((name) => !Object.is(next[name], current[name]))) patch(store, id, { ...current, ...next })
}

export function updateSessionStream(key: TimelineCacheKey, fields: StreamWrite<SessionStreamState>): void {
  writeStream(streams, sessionStreamKey(key), () => initialSessionStream(key), fields)
}

export function forgetSessionStream(key: TimelineCacheKey): void {
  patch(streams, sessionStreamKey(key), undefined)
}
