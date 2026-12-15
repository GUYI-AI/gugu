/**
 * 手机端「看会话」这一半的本地库。
 *
 * owner 2026-09-09 拍板要：「手机端有些东西不需要每次都重新去请求，手机上应该有个数据库，
 * 把这些信息和消息存储起来」。在这之前这一半只有一份 `localStorage` 底稿 —— 5 条会话 ×
 * 每条 12 轮、512KB 封顶，于是往上一翻、切到第六条会话、回列表页，三种情况全都要重新回源，
 * 在他眼里那仍然是「每次都要请求」。
 *
 * 为什么是 IndexedDB 而不是 `localStorage`：后者只有 ~5MB，而且是**同步** API ——
 * 一条流式消息每秒推好几次，每次都整份序列化会直接卡住主线程，那正是这一批要消灭的那种卡。
 * 聊天那一半（`lib/localSyncDb.ts`）早就是这么做的，这里只是把同一条路补到看会话这一半。
 *
 * ⚠️ 这里存的**不是事实源**。它只负责让第一帧有东西，画出来之后立刻拿游标去对账；
 * 机器一旦说「世代变了」（记录被改写、整份重读），手里这份必须整份换掉。
 * 否则屏幕上会留下一份过期且永不更新的历史 —— 它不报错，和「读得慢」分辨不出来。
 */

import { createIndexedDbHandle, type IndexedDbHandle } from '@/lib/indexedDbHandle'
import { rendererLogger } from '@/lib/log'
import { scheduleLegacyTimelineCleanup } from './timeline-legacy-cleanup'
export { TIMELINE_KEY_PREFIX } from './timeline-legacy-cleanup'

const log = rendererLogger('agent-watch-store')

// 名字是历史原因留下的(这个库先给手机「看会话」用,后来桌面的远程会话目录也存在这里):改名会让所有手机冷一次,
// 又没有实际收益,❌ 改。
const DB_NAME = 'gugu.agentWatch.v1'
const SCHEMA_VERSION = 1

const AGENT_WATCH_STORES = ['timeline', 'sessions', 'meta'] as const
export type AgentWatchStoreName = (typeof AGENT_WATCH_STORES)[number]

export type LocalRow = { key: string; savedAt: number; [field: string]: unknown }

// Version both the directory and the physical keys so an old tab cannot overwrite bounded entries.
export const TIMELINE_INDEX_KEY = 'timeline-index-v2'
export const TIMELINE_ENTRY_BYTES = 4 * 1024 * 1024
export const TIMELINE_KEY_BYTES = 512
const TIMELINE_TOTAL_BYTES = 64 * 1024 * 1024
const TIMELINE_ENTRIES = 50

type EntryInfo = { key: string; savedAt: number; bytes: number }
type TimelineWrite = { key: string; savedAt: number; row: (LocalRow & { bytes: number }) | null }

function timelineIndexAfter(index: LocalRow | null, update: TimelineWrite) {
  const items = (Array.isArray(index?.items) ? index.items : []) as EntryInfo[]
  if (items.some((item) => item.key === update.key && item.savedAt > update.savedAt)) return null
  const next = items.filter((item) => item.key !== update.key)
  if (update.row) next.unshift({ key: update.key, savedAt: update.savedAt, bytes: update.row.bytes })
  next.sort((a, b) => b.savedAt - a.savedAt)
  let bytes = 0
  const keep = next.filter((item, i) => i < TIMELINE_ENTRIES && (bytes += item.bytes) <= TIMELINE_TOTAL_BYTES)
  const retained = new Set(keep.map((item) => item.key))
  const remove = next.filter((item) => !retained.has(item.key)).map((item) => item.key)
  if (!update.row) remove.push(update.key)
  return { keep, remove, put: update.row && retained.has(update.key) ? update.row : null }
}

export interface AgentWatchLocalStore {
  readAll(store: AgentWatchStoreName): Promise<LocalRow[]>
  read(store: AgentWatchStoreName, key: string): Promise<LocalRow | null>
  put(store: AgentWatchStoreName, row: LocalRow): Promise<void>
  delete(store: AgentWatchStoreName, key: string): Promise<void>
  writeTimeline(update: TimelineWrite): Promise<void>
  clear(): Promise<void>
}

/**
 * 拿不到 IndexedDB 时的退路（无痕模式、存储被禁、单测里的 jsdom）。
 *
 * 退成纯内存而不是抛错：**没有本地库只是回到「每次都请求」，不该让看会话这件事本身坏掉。**
 */
function createMemoryStore(): AgentWatchLocalStore {
  const tables = new Map<AgentWatchStoreName, Map<string, LocalRow>>(
    AGENT_WATCH_STORES.map((name) => [name, new Map<string, LocalRow>()])
  )
  return {
    async readAll(store) {
      return [...(tables.get(store)?.values() ?? [])]
    },
    async read(store, key) {
      return tables.get(store)?.get(key) ?? null
    },
    async put(store, row) {
      tables.get(store)?.set(row.key, row)
    },
    async delete(store, key) {
      tables.get(store)?.delete(key)
    },
    async writeTimeline(update) {
      const timeline = tables.get('timeline')!
      const meta = tables.get('meta')!
      const next = timelineIndexAfter(meta.get(TIMELINE_INDEX_KEY) ?? null, update)
      if (!next) return
      for (const key of next.remove) timeline.delete(key)
      if (next.put) timeline.set(next.put.key, next.put)
      meta.set(TIMELINE_INDEX_KEY, { key: TIMELINE_INDEX_KEY, savedAt: update.savedAt, items: next.keep })
    },
    async clear() {
      for (const table of tables.values()) table.clear()
    }
  }
}

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DB_NAME, SCHEMA_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      for (const name of AGENT_WATCH_STORES) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'key' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('indexedDB open failed'))
    // 另一个标签页卡着旧版本时 upgrade 会一直挂着。挂着比报错更糟(页面永远在等)，
    // 所以给它一个了断：这次打开失败，下次再开。
    request.onblocked = () => reject(new Error('indexedDB upgrade blocked'))
  })
}

function run<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('indexedDB request failed'))
  })
}

function createIndexedDbStore(handle: IndexedDbHandle): AgentWatchLocalStore {
  const tx = async (store: AgentWatchStoreName, mode: IDBTransactionMode): Promise<IDBObjectStore> =>
    (await handle.get()).transaction(store, mode).objectStore(store)
  return {
    readAll: async (store) => run((await tx(store, 'readonly')).getAll() as IDBRequest<LocalRow[]>),
    read: async (store, key) =>
      (await run((await tx(store, 'readonly')).get(key) as IDBRequest<LocalRow | undefined>)) ?? null,
    put: async (store, row) => { await run((await tx(store, 'readwrite')).put(row)) },
    delete: async (store, key) => { await run((await tx(store, 'readwrite')).delete(key)) },
    async writeTimeline(update) {
      const db = await handle.get()
      const transaction = db.transaction(['timeline', 'meta'], 'readwrite')
      const done = committed(transaction)
      const timeline = transaction.objectStore('timeline')
      const meta = transaction.objectStore('meta')
      const read = meta.get(TIMELINE_INDEX_KEY)
      // Queue every operation while the request callback keeps the transaction active, including on WebKit.
      read.onsuccess = () => {
        try {
          const next = timelineIndexAfter(read.result as LocalRow | null, update)
          if (!next) return
          for (const key of next.remove) timeline.delete(key)
          if (next.put) timeline.put(next.put)
          meta.put({ key: TIMELINE_INDEX_KEY, savedAt: update.savedAt, items: next.keep })
        } catch {
          transaction.abort()
        }
      }
      await done
    },
    async clear() {
      const db = await handle.get()
      const transaction = db.transaction(AGENT_WATCH_STORES, 'readwrite')
      const done = committed(transaction)
      for (const name of AGENT_WATCH_STORES) transaction.objectStore(name).clear()
      await done
    }
  }
}

function committed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'))
  })
}

let opening: Promise<AgentWatchLocalStore> | null = null

/**
 * 拿本地库。整个进程共用一份连接 —— 每次读写都开一次库，光开库就比省下来的那次请求还贵。
 *
 * 打不开就让这一次调用失败并记一条 error，下一次调用重新打开：❌ 退成内存库后一直用到页面关掉 ——
 * 手机从后台回来、WebKit 的存储进程刚被回收时，打不开只是一时的。
 */
export function getAgentWatchStore(factory?: IDBFactory): Promise<AgentWatchLocalStore> {
  if (opening) return opening
  const idb = factory ?? (typeof indexedDB === 'undefined' ? null : indexedDB)
  if (!idb) return opening = Promise.resolve(createMemoryStore())
  const handle = createIndexedDbHandle(async () => {
    const db = await openDatabase(idb)
    scheduleLegacyTimelineCleanup(db, (error) => {
      log.warn({ error: String(error) }, 'legacy timeline cache cleanup stopped; resumes on open')
    })
    return db
  })
  const attempt: Promise<AgentWatchLocalStore> = handle.get().then(() => createIndexedDbStore(handle), (error: unknown) => {
    if (opening === attempt) opening = null
    handle.close()
    log.error({ error: String(error) }, 'agent watch local store could not be opened')
    throw error
  })
  return opening = attempt
}
