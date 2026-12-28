// See docs/design/concepts.md for the shared file index and device-local copies.
import { readFile } from 'node:fs/promises'
import { coreLogger } from '@gugu/core/log'
import { atomicWriteText, resolveGuguHome } from '@gugu/core/local/state/paths'
import { fileRefKey, requireFileRevision, type FileRef, type FileRevision } from '@gugu/core/shared/fileResolver'
import { homePath } from '@gugu/core/local/state/localData'

const FILE_NAME = 'held-files.json'
/**
 * @@@held-files-two-writers - Where accounts run in processes of their own, an account's home has two writers: its
 * process, and the window publishing as it. Each rewrites a file of its own, so neither drops the other's record (a disk
 * lock is ruled out: state/fileLocks.ts). Both are read; where both name an item, the reader's own record stands.
 */
const WINDOW_FILE_NAME = 'held-files-window.json'
const WRITER = 'GUGU_HELD_FILES_WRITER'
/** An account's home as the window works in it. */
export const windowHeldFiles = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...env, [WRITER]: 'window' })
/** The file this side writes, then the other side's. */
const fileNames = (env: NodeJS.ProcessEnv) => env[WRITER] === 'window' ? [WINDOW_FILE_NAME, FILE_NAME] as const : [FILE_NAME, WINDOW_FILE_NAME] as const
/** Items whose file records this device caches per account; past it the least recently written go (a miss asks the database). */
const FILE_CACHE_MAX = 2000

/** `{ <account id>: { <item id>: record } }`, oldest first. */
type Records = Partial<Record<string, Record<string, FileRevision>>>

type FileName = typeof FILE_NAME | typeof WINDOW_FILE_NAME
const filePath = (env: NodeJS.ProcessEnv, name: FileName) => homePath(resolveGuguHome(env), name)

/** A damaged index is a miss. Only a normal queued write replaces it; I/O errors still stop the caller. */
async function readIndex(env: NodeJS.ProcessEnv, name: FileName): Promise<Records> {
  let text: string
  try {
    text = await readFile(filePath(env, name), 'utf8')
  } catch (error) {
    if ((error as { code?: string } | null)?.code === 'ENOENT') return {}
    throw new Error(`held file records ${filePath(env, name)} are unreadable`, { cause: error })
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Records
  coreLogger('file-cache').warn({ reason: parsed === undefined ? 'invalid-json' : 'invalid-root' }, 'Ignoring damaged held file index')
  return {}
}

/** Both sides' records, each account's together. */
async function readRecords(env: NodeJS.ProcessEnv): Promise<Records> {
  const [own, other] = await Promise.all(fileNames(env).map(name => readIndex(env, name)))
  const records: Records = { ...other }
  for (const [owner, mine] of Object.entries(own!)) records[owner] = { ...records[owner], ...mine }
  return records
}

// One write queue for this side's file: read-modify-write in order, so one write never drops another's record.
let writeQueue: Promise<void> = Promise.resolve()
function mutateRecords(env: NodeJS.ProcessEnv, mutate: (records: Records) => boolean): Promise<void> {
  const next = writeQueue.then(async () => {
    const [name] = fileNames(env), records = await readIndex(env, name)
    if (mutate(records)) await atomicWriteText(filePath(env, name), `${JSON.stringify(records, null, 2)}\n`)
  })
  writeQueue = next.catch(() => {})
  return next
}

/** The fields of a file record this device keeps and answers with. */
function revisionRecord(revision: FileRevision): FileRevision {
  const { source, item_id, chat_id, file_name, content_type, size_bytes, sha256, host_device_id, host_project_id, host_account_id, host_root, relative_path, workspace } = revision
  return { source, item_id, chat_id, file_name, content_type, size_bytes, sha256, host_device_id, host_project_id, host_account_id, host_root: host_root ?? null, relative_path, ...(workspace ? { workspace } : {}) }
}

/** This device's file record, when the record says this account's device holds it; null otherwise. */
function held(ownerId: string, deviceId: string, revision: FileRevision): FileRevision | null {
  requireFileRevision(revision)
  return revision.source === 'local' && !!revision.chat_id && revision.host_account_id === ownerId && revision.host_device_id === deviceId
    ? revisionRecord(revision) : null
}

/** Put a file record into the account's cache, as its most recent entry, and drop the oldest past FILE_CACHE_MAX. */
function putRevision(records: Records, ownerId: string, revision: FileRevision): boolean {
  const mine = records[ownerId] ??= {}
  const record = revisionRecord(revision)
  const cached = Object.hasOwn(mine, revision.item_id!) ? mine[revision.item_id!] : undefined
  if (cached && JSON.stringify(cached) === JSON.stringify(record)) return false
  delete mine[revision.item_id!]
  mine[revision.item_id!] = record
  const items = Object.keys(mine)
  for (const item of items.slice(0, Math.max(0, items.length - FILE_CACHE_MAX))) delete mine[item]
  return true
}

/** Every account's records in a home, both sides'. */
export const heldRecords = (env: NodeJS.ProcessEnv) => readRecords(env)

/** Records another home kept of this account's files (`@@@kept-files-carry`): those this one lacks join as its oldest. */
export function adoptProjectFiles(older: Record<string, FileRevision>, ownerId: string, env: NodeJS.ProcessEnv): Promise<void> {
  const found = Object.entries(older)
  if (!found.length) return Promise.resolve()
  return mutateRecords(env, records => {
    const mine = records[ownerId] ?? {}
    const added = found.filter(([item]) => !Object.hasOwn(mine, item))
    if (!added.length) return false
    records[ownerId] = Object.fromEntries([...added, ...Object.entries(mine)].slice(-FILE_CACHE_MAX))
    return true
  })
}

/** A file this device just published: its record goes into the cache. */
export async function rememberProjectFile(revision: FileRevision, ownerId: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  requireFileRevision(revision)
  if (revision.source !== 'local' || revision.host_account_id !== ownerId || !revision.chat_id) throw new Error('File owner or group mismatch')
  await mutateRecords(env, records => putRevision(records, ownerId, revision))
}

/** The account's cached file record of an item, if the cache has one. */
function cachedRecord(records: Records, ownerId: string, itemId: string): FileRevision | undefined {
  const mine = records[ownerId]
  return mine && Object.hasOwn(mine, itemId) ? mine[itemId] : undefined
}

export async function findProjectFileByName(chat: string, name: string, ownerId: string, deviceId: string, env: NodeJS.ProcessEnv = process.env) {
  const found = Object.values((await readRecords(env))[ownerId] ?? {}).find(row => row.chat_id === chat && row.workspace?.path === name)
  return found ? held(ownerId, deviceId, found) : null
}

/** The database's record of a file as it is now. */
export type ProjectFileLookup = (ref: { item_id: string }) => Promise<FileRevision | null>

/**
 * Does this device hold this file as it is now: the database's record says so (this account, this device); its answer is
 * cached. Without `lookup` only the cache answers, with no network: the file as this device last kept it, which another
 * device may have moved past. The cache is capped, so its miss is no proof of absence.
 */
export async function readProjectFile(ref: FileRef, ownerId: string, deviceId: string, env: NodeJS.ProcessEnv = process.env, lookup?: ProjectFileLookup): Promise<FileRevision | null> {
  fileRefKey(ref)
  if (!('item_id' in ref) || !ownerId || !deviceId) return null
  const cached = cachedRecord(await readRecords(env), ownerId, ref.item_id)
  const answer = lookup ? await lookup({ item_id: ref.item_id }) : cached
  if (!answer || answer.item_id !== ref.item_id) return null
  // The database's answer, with where publication put it in the folder (`workspace`) when the cache holds the same bytes.
  const record = cached?.workspace && cached.sha256 === answer.sha256 && answer !== cached ? { ...answer, workspace: cached.workspace } : answer
  const revision = held(ownerId, deviceId, record)
  if (revision && record !== cached) await mutateRecords(env, records => putRevision(records, ownerId, revision))
  return revision
}

/** A file of `sha256` this device holds for the account, as its file records say (no database lookup). */
export async function heldRevisionBySha(sha256: string, ownerId: string, deviceId: string, env: NodeJS.ProcessEnv = process.env): Promise<FileRevision | null> {
  for (const record of Object.values((await readRecords(env))[ownerId] ?? {})) {
    const revision = record.sha256 === sha256 ? held(ownerId, deviceId, record) : null
    if (revision) return revision
  }
  return null
}
