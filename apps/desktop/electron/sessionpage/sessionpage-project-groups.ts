// @@@sessionpage TASKPAGE-FUSION — 这台机器发布过的文件版本记录的缓存,外加旧版本留下的「项目 id → 群 id」对照。
//
// 群就是项目以后,这份对照不再写:它只为旧文件留着 —— 旧版本把文件发布在某个项目下(host_project_id),
// 这台机器是否还持有它,按发布时那个项目绑的群来认(keptFor)。新文件都在设备库(DEVICE_STORE)里,不查对照。
//
// 读不动(坏 JSON / 权限)就抛:当成空会把旧文件当成不在本机。写入路径原子落盘,避免半截 JSON。
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteText, resolveGuguHome } from '@gugu/core/local/state/paths'
import { DEVICE_STORE, fileRefKey, requireFileRevision, type FileRef, type FileRevision } from '@gugu/core/shared/fileResolver'

const FILE_NAME = 'taskpage-project-groups.json'

function filePath(env: NodeJS.ProcessEnv): string {
  return join(resolveGuguHome(env), FILE_NAME)
}

// 对照按账号分区(文件形状 v2:`{ owners: { <uid>: { <projectId>: <chatId> } }, files }`)。v1 平铺时代归属不明的条目
// 从没发布过文件,读时不认、下次写时去掉。
type ProjectMap = Record<string, string>
interface Mapping {
  owners: Record<string, ProjectMap>
  /**
   * This device's own file versions, by item: a cache of the database's version records (immutable per version), filled
   * when this device publishes a version or the database answers for one, at most FILE_CACHE_MAX items per account.
   * Whether this device still holds a version is decided at read time from the binding, never by dropping entries.
   */
  files?: Record<string, Record<string, FileRevision>>
}

function readProjectMap(source: unknown): ProjectMap {
  const out: ProjectMap = {}
  if (!source || typeof source !== 'object' || Array.isArray(source)) return out
  for (const [projectId, chatId] of Object.entries(source as Record<string, unknown>)) {
    if (projectId && typeof chatId === 'string' && chatId) out[projectId] = chatId
  }
  return out
}

function parseMapping(parsed: unknown): Mapping {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('project group mapping is not an object')
  const raw = parsed as Record<string, unknown>
  if (!raw.owners || typeof raw.owners !== 'object' || Array.isArray(raw.owners)) return { owners: {} }
  const owners: Record<string, ProjectMap> = {}
  for (const [ownerId, map] of Object.entries(raw.owners as Record<string, unknown>)) {
    if (ownerId) owners[ownerId] = readProjectMap(map)
  }
  return { owners, files: raw.files as Mapping['files'] }
}

/** The file as it is. Only a first run (no file) reads as empty; any other failure throws (❌ an empty mapping). */
async function loadMapping(env: NodeJS.ProcessEnv): Promise<Mapping> {
  let text: string
  try {
    text = await readFile(filePath(env), 'utf8')
  } catch (error) {
    if ((error as { code?: string } | null)?.code === 'ENOENT') return { owners: {} }
    throw new Error(`project group mapping ${filePath(env)} is unreadable`, { cause: error })
  }
  try {
    return parseMapping(JSON.parse(text) as unknown)
  } catch (error) {
    throw new Error(`project group mapping ${filePath(env)} is unreadable`, { cause: error })
  }
}

async function writeMapping(mapping: Mapping, env: NodeJS.ProcessEnv): Promise<void> {
  await atomicWriteText(filePath(env), `${JSON.stringify(mapping, null, 2)}\n`)
}

// 同一个 main 进程里可能有多个写者(发布、读时缓存)同时改这份文件:read-modify-write 不串行化 = 后写覆盖先写。
// 用一条 promise 链把所有变更排队(❌ 各自读改写)。
let writeQueue: Promise<void> = Promise.resolve()
function enqueue(mutate: () => Promise<void>): Promise<void> {
  const next = writeQueue.then(mutate, mutate)
  writeQueue = next.catch(() => {})
  return next
}

/** The sole write path: read, change and write the file in the queue. */
async function mutateMapping(env: NodeJS.ProcessEnv, mutate: (mapping: Mapping) => Promise<void>): Promise<void> {
  await enqueue(async () => mutate(await loadMapping(env)))
}

/** A revision this device keeps for its chat: under a project still bound to that chat, or in its device store (no binding). */
function keptFor(mapping: Mapping, ownerId: string, revision: FileRevision): boolean {
  return revision.host_project_id === DEVICE_STORE || mapping.owners[ownerId]?.[revision.host_project_id!] === revision.chat_id
}

/** The fields of a version record this device keeps and answers with (roots are resolved from the project registry at read time). */
function revisionRecord(revision: FileRevision): FileRevision {
  const { source, item_id, version, chat_id, file_name, content_type, size_bytes, sha256, host_device_id, host_project_id, host_account_id, relative_path, workspace } = revision
  return { source, item_id, version, chat_id, file_name, content_type, size_bytes, sha256, host_device_id, host_project_id, host_account_id, relative_path, ...(workspace ? { workspace } : {}) }
}

/** This device's version record, while this device holds it for its chat; null otherwise. */
function held(mapping: Mapping, ownerId: string, deviceId: string, revision: FileRevision): FileRevision | null {
  requireFileRevision(revision)
  return revision.source === 'local' && !!revision.chat_id && revision.host_account_id === ownerId && revision.host_device_id === deviceId &&
    keptFor(mapping, ownerId, revision) ? revisionRecord(revision) : null
}

/** Items whose version records this device caches per account; past it the least recently written go (a miss asks the database). */
const FILE_CACHE_MAX = 2000

/** Put a version record into the account's cache, as its most recent entry, and drop the oldest past FILE_CACHE_MAX. */
function putRevision(mapping: Mapping, ownerId: string, revision: FileRevision): void {
  const mine = (mapping.files ??= {})[ownerId] ??= {}
  delete mine[revision.item_id!]
  mine[revision.item_id!] = revisionRecord(revision)
  const items = Object.keys(mine)
  for (const item of items.slice(0, Math.max(0, items.length - FILE_CACHE_MAX))) delete mine[item]
}

/** Keep a version record of this device's in the cache (the newest one per item). */
function cacheRevision(revision: FileRevision, ownerId: string, env: NodeJS.ProcessEnv): Promise<void> {
  return mutateMapping(env, async (mapping) => {
    const mine = mapping.files?.[ownerId]
    const cached = mine && Object.hasOwn(mine, revision.item_id!) ? mine[revision.item_id!] : undefined
    if (cached && cached.version! >= revision.version!) return
    putRevision(mapping, ownerId, revision)
    await writeMapping(mapping, env)
  })
}

/** A version this device just published: its record goes into the cache, under a binding still current. */
export async function rememberProjectFile(revision: FileRevision, ownerId: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  requireFileRevision(revision)
  if (revision.source !== 'local' || revision.host_account_id !== ownerId || !revision.chat_id) throw new Error('File owner or group mismatch')
  await mutateMapping(env, async (mapping) => {
    if (!keptFor(mapping, ownerId, revision)) throw new Error('Project binding changed')
    putRevision(mapping, ownerId, revision)
    await writeMapping(mapping, env)
  })
}

export async function findProjectFileByName(chat: string, name: string, ownerId: string, deviceId: string, env: NodeJS.ProcessEnv = process.env) {
  const mapping = await loadMapping(env)
  const found = Object.values(mapping.files?.[ownerId] ?? {}).find(row => row.chat_id === chat && row.workspace?.path === name)
  return found ? held(mapping, ownerId, deviceId, found) : null
}

/** The database's record of one version of a file (its current one when no version is named). */
export type ProjectFileVersionLookup = (ref: { item_id: string; version?: number }) => Promise<FileRevision | null>

/**
 * Does this device hold this version of a file: the database's version record says so (this account, this device, a
 * project of this device's that is still bound to the file's chat, or its device store). A named version the cache has is
 * answered from it (a version record never changes); anything else is asked of the database, and its answer is cached.
 * Without `lookup` only the cache answers, with no network: a named version it has, or with none named the newest version
 * this device keeps, which another device may have moved past. The cache is capped, so its miss is no proof of absence.
 */
export async function readProjectFile(ref: FileRef, ownerId: string, deviceId: string, env: NodeJS.ProcessEnv = process.env, lookup?: ProjectFileVersionLookup): Promise<FileRevision | null> {
  fileRefKey(ref)
  if (!('item_id' in ref) || !ownerId || !deviceId) return null
  const mapping = await loadMapping(env)
  const mine = mapping.files?.[ownerId]
  const cached = mine && Object.hasOwn(mine, ref.item_id) ? mine[ref.item_id] : undefined
  const answer = (ref.version === undefined ? !lookup : cached?.version === ref.version) ? cached
    : await lookup?.(ref.version === undefined ? { item_id: ref.item_id } : { item_id: ref.item_id, version: ref.version })
  if (!answer || answer.item_id !== ref.item_id || ref.version !== undefined && answer.version !== ref.version) return null
  // The cached record of the same version is the same record, with where publication put it in the folder (`workspace`).
  const record = cached && cached.version === answer.version ? cached : answer
  const revision = held(mapping, ownerId, deviceId, record)
  if (revision && record !== cached) await cacheRevision(revision, ownerId, env)
  return revision
}

/** A version of `sha256` this device holds for the account, as its version records say (no database lookup). */
export async function heldRevisionBySha(sha256: string, ownerId: string, deviceId: string, env: NodeJS.ProcessEnv = process.env): Promise<FileRevision | null> {
  const mapping = await loadMapping(env)
  for (const record of Object.values(mapping.files?.[ownerId] ?? {})) {
    const revision = record.sha256 === sha256 ? held(mapping, ownerId, deviceId, record) : null
    if (revision) return revision
  }
  return null
}
