import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import JSZip from 'jszip'
import { resolveToolsHome, retryWindowsFileLock } from '@gugu/core/local/state/paths'
import { createLogger } from '../lib/logger'
import {
  ARCHIVE_NAME,
  MANIFEST_NAME,
  parseBundleManifest,
  type NpmBundleManifest
} from './format.cjs'
import { homePath } from '@gugu/core/local/state/localData'

const log = createLogger('bundled-npm')
const preparations = new Map<string, Promise<string | null>>()
const MARKER = '.gugu-npm-complete.json'
const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT'

/** The cache's content no longer matches the archive. A filesystem that refuses to be read is a different error. */
class CacheDamage extends Error {}
// Gone, or a directory on its path replaced by a file.
const isGone = (error: unknown): boolean => isMissing(error) || (error as NodeJS.ErrnoException).code === 'ENOTDIR'

/** The file's bytes, or damage when it is gone (quarantined, cleaned away); any other read failure stays itself. */
async function readCached(location: string, missing: string): Promise<Buffer> {
  try {
    return await readFile(location)
  } catch (error) {
    if (isGone(error)) throw new CacheDamage(missing)
    throw error
  }
}

const parseCached = <T>(bytes: Buffer, broken: string): T => {
  try {
    return JSON.parse(bytes.toString('utf8')) as T
  } catch {
    throw new CacheDamage(broken)
  }
}

async function readManifest(bundleRoot: string): Promise<NpmBundleManifest | null> {
  let bytes: string
  try {
    bytes = await readFile(join(bundleRoot, MANIFEST_NAME), 'utf8')
  } catch (error) {
    if (isMissing(error)) return null // Development/server and non-Windows packages retain their loose npm.
    throw error
  }
  return parseBundleManifest(JSON.parse(bytes) as unknown)
}

async function eachFile<T>(entries: T[], operation: (entry: T) => Promise<void>): Promise<void> {
  // Bound open handles while keeping all filesystem work off the Electron main thread.
  let next = 0
  let failed = false
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(8, entries.length) }, async () => {
      while (!failed && next < entries.length) {
        try {
          await operation(entries[next++])
        } catch (error) {
          failed = true
          throw error
        }
      }
    })
  )
  const failure = results.find((result) => result.status === 'rejected')
  if (failure?.status === 'rejected') throw failure.reason
}

async function verifyFiles(root: string, manifest: NpmBundleManifest): Promise<void> {
  await eachFile(manifest.files, async (file) => {
    const location = join(root, ...file.path.split('/'))
    const failed = `[bundled-npm] Cached npm file failed verification: ${file.path}`
    let info
    try {
      info = await lstat(location)
    } catch (error) {
      if (isGone(error)) throw new CacheDamage(failed)
      throw error
    }
    if (
      !info.isFile() ||
      info.size !== file.size ||
      hash(await readCached(location, failed)) !== file.sha256
    ) {
      throw new CacheDamage(failed)
    }
  })
  const metadata = '[bundled-npm] npm package metadata does not match its manifest'
  const pkg = parseCached<{
    version?: unknown
    bundleDependencies?: unknown
    bundledDependencies?: unknown
  }>(await readCached(join(root, 'package.json'), metadata), metadata)
  const bundled = pkg.bundleDependencies ?? pkg.bundledDependencies ?? []
  if (
    pkg.version !== manifest.version ||
    !Array.isArray(bundled) ||
    JSON.stringify([...bundled].sort()) !== JSON.stringify([...manifest.bundledDependencies].sort())
  ) {
    throw new CacheDamage(metadata)
  }
}

async function verifiedCache(root: string, manifest: NpmBundleManifest): Promise<boolean> {
  // Check absence before reading the marker: another process may atomically
  // publish a complete directory between these reads. An existing cache is verified whole.
  try {
    await lstat(root)
  } catch (error) {
    if (isMissing(error)) return false
    throw error
  }
  const incomplete = `[bundled-npm] Incomplete npm cache: ${root}`
  const marker = parseCached<{ sha256?: unknown; version?: unknown }>(await readCached(join(root, MARKER), incomplete), incomplete)
  if (marker.sha256 !== manifest.sha256 || marker.version !== manifest.version) {
    throw new CacheDamage(`[bundled-npm] npm cache identity mismatch: ${root}`)
  }
  await verifyFiles(root, manifest)
  return true
}

// A cache that no longer matches the archive (a file quarantined by antivirus, removed by a cleaner or by hand, a
// marker gone) is moved out of the way whole and the archive, verified above, extracted again. ❌ Throwing instead made
// every engine install fail until the user found and deleted the directory. Damaged code is never launched.
async function setAside(cache: string, cacheBase: string, damage: CacheDamage): Promise<void> {
  log.warn({ damage: damage.message }, 'npm cache damaged; extracting it again')
  const aside = join(cacheBase, `.npm-damaged-${randomUUID()}`)
  try {
    await retryWindowsFileLock(() => rename(cache, aside))
  } catch (error) {
    if (isMissing(error)) return // Another process set it aside first.
    throw error
  }
  try {
    await retryWindowsFileLock(() => rm(aside, { recursive: true, force: true }))
  } catch (error) {
    log.warn({ aside, err: String(error) }, 'could not remove the damaged npm cache')
  }
}

async function prepare(appRoot: string, cacheBase: string): Promise<string | null> {
  const bundleRoot = join(appRoot, '..', 'npm-bundle')
  const manifest = await readManifest(bundleRoot)
  if (!manifest) return null
  const archive = await readFile(join(bundleRoot, ARCHIVE_NAME))
  if (hash(archive) !== manifest.sha256)
    throw new Error('[bundled-npm] Offline npm archive checksum mismatch')
  const cache = join(cacheBase, `${manifest.version}-${manifest.sha256}`)
  const cli = join(cache, 'bin', 'npm-cli.js')
  try {
    if (await verifiedCache(cache, manifest)) return cli
  } catch (error) {
    if (!(error instanceof CacheDamage)) throw error
    await setAside(cache, cacheBase, error)
  }
  const zip = await JSZip.loadAsync(archive)
  const entries = Object.values(zip.files).filter((entry) => !entry.dir)
  if (
    entries.length !== manifest.files.length ||
    entries.some(
      (entry) => entry.unsafeOriginalName !== undefined && entry.unsafeOriginalName !== entry.name
    )
  ) {
    throw new Error('[bundled-npm] Unexpected or unsafe npm archive entries')
  }
  const declared = new Set(manifest.files.map((file) => file.path))
  if (
    entries.some(
      (entry) =>
        !declared.has(entry.name) ||
        (typeof entry.unixPermissions === 'number' &&
          (entry.unixPermissions & 0o170000) === 0o120000)
    )
  ) {
    throw new Error('[bundled-npm] Undeclared npm archive entry or symbolic link')
  }
  await mkdir(cacheBase, { recursive: true, mode: 0o700 })
  const staging = await mkdtemp(join(cacheBase, '.npm-staging-'))
  try {
    await eachFile(manifest.files, async (file) => {
      const data = await zip.file(file.path)?.async('nodebuffer')
      if (!data || data.length !== file.size || hash(data) !== file.sha256) {
        throw new Error(`[bundled-npm] npm archive file failed verification: ${file.path}`)
      }
      const destination = join(staging, ...file.path.split('/'))
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
      await writeFile(destination, data, { mode: file.mode })
    })
    await verifyFiles(staging, manifest)
    await writeFile(
      join(staging, MARKER),
      JSON.stringify({ sha256: manifest.sha256, version: manifest.version }),
      { mode: 0o600 }
    )
    try {
      await retryWindowsFileLock(() => rename(staging, cache))
    } catch (error) {
      // Other processes may share a home. Publish only whole immutable directories, without a disk
      // lock that could outlive its owner. A valid winner is reusable; other failures stay errors.
      if (!(await verifiedCache(cache, manifest))) throw error
    }
    return cli
  } finally {
    await retryWindowsFileLock(() => rm(staging, { recursive: true, force: true }))
  }
}

/** Coalesce concurrent requests in the single main process; cross-process publication uses rename. */
export function prepareBundledNpm(appRoot: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const cacheBase = homePath(resolveToolsHome(env), 'cache', 'bundled-npm')
  const key = `${resolve(appRoot)}\0${resolve(cacheBase)}`
  const existing = preparations.get(key)
  if (existing) return existing
  const pending = prepare(appRoot, cacheBase).finally(() => {
    if (preparations.get(key) === pending) preparations.delete(key)
  })
  preparations.set(key, pending)
  return pending
}
