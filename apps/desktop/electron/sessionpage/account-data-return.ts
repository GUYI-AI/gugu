import { createDecipheriv } from 'node:crypto'
import { constants, existsSync, readFileSync } from 'node:fs'
import { chmod, copyFile, lstat, mkdir, readdir, readFile, readlink, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { SafeStorage } from 'electron'
import { agentOwnerUserId, readHumanAuthSession, type LocalAgentRecord } from '@gugu/core'
import { directoryLinkType } from '@gugu/session-core/agents/plugins/helpers'
import { createClaudeCredentialStore } from '../session/main/core/agents/claude-credential-store'
import { CURRENT_DB_FILENAME } from '../session/main/db/default-path'
import { applyAccountEnv, killAccountTmuxServer } from '../server/server-layout'
import { holdDirectory, releaseDirectory } from '../server/server-account-instance-lock'

/**
 * @@@account-data-return - Beta and development builds of late December 2026 ran each signed-in account in a process of its
 * own. That process kept in `accounts/<id>` (its userData) and `accounts/<id>/home` (its Gugu home) what the window keeps
 * once for the computer: agents and their sign-ins, Apps and their data, harness connections, tools. The first window start
 * after such a build brings it back, for every account at once, before anything reads it. The sessions stay where they
 * are: `accounts/<id>` holds them either way (session-data-dir.ts).
 * - One rule where both sides have something: the newer one stays. What it replaces goes to `replaced-by-account-data`
 *   beside it; the accounts' own copies are left as they are.
 * - Such an account is known by the marker its process's first start left (MARKER). It is renamed last, so a return cut
 *   short runs again to the same end: a copy appears whole (renamed into place) with its original's time.
 * - Saved keys were sealed with a key file, since a process without a window has no system keychain. They are sealed again
 *   with the system's; the ones that cannot be are named to the person.
 */
const MARKER = '.machine-home-carried'
const RETURNED = '.machine-home-returned'
const REPLACED = 'replaced-by-account-data'
const PARTIAL = '.returning'

/** In an account's home but the computer's own (the window kept them itself), caches, or made again at each start. */
const LEFT_IN_HOME = new Set(['agent-homes', 'agents', 'bin', 'acp-bridges', 'cache', 'capability-packages', 'devices', 'device-runtime-owner.json',
  'auth.json', 'engine-pids', 'desktop-user-data-path', 'private', 'agents.json', 'agents.json.lock', MARKER, RETURNED,
  'file-store', 'file-cache', 'attachments', 'device-reads', 'project-files'])
/** What of an account's userData comes back, and how many folders down one thing lies: an App, a connection. */
const USER_DATA = { apps: 2, 'app-sources': 2, 'extension-data': 2, 'harness-connections': 3, 'first-run-apps.json': 1, 'host-dependencies.json': 1 }
/** Lists the window keeps once for every App or account: joined key by key, not one instead of the other. */
const joined = (relative: string) => /^(apps[\\/]\.[^\\/]+|app-inbox-sources|device-free-credits)\.json$/.test(relative)

type Roster = { agents: LocalAgentRecord[] }
export type AccountDataReturn = { accounts: number; ms: number; lostKeys: string[] }

const readJson = async <T>(file: string) => JSON.parse(await readFile(file, 'utf8')) as T
const children = (directory: string) => existsSync(directory) ? readdir(directory) : Promise.resolve([])

/** When the newest file of a file or folder was written, in whole ms; -1 when there is nothing. A folder's own time says only when it was copied. */
async function newest(file: string): Promise<number> {
  const found = await stat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  // A link to nothing is still something.
  if (!found) return lstat(file).then(() => 0, () => -1)
  if (!found.isDirectory()) return Math.floor(found.mtimeMs)
  let time = 0
  for (const entry of await readdir(file, { withFileTypes: true })) if (!entry.isSymbolicLink()) time = Math.max(time, await newest(path.join(file, entry.name)))
  return time
}

/** Written whole, with the time of what it was made from. */
async function writeWhole(file: string, text: string, time: number): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  await writeFile(file + PARTIAL, text, { mode: 0o600 })
  await utimes(file + PARTIAL, new Date(time), new Date(time))
  await rename(file + PARTIAL, file)
}

/** `move`: where a link into the account's folders leads once they are the window's. */
async function copy(from: string, to: string, move: (target: string) => string): Promise<void> {
  const entry = await lstat(from)
  if (entry.isSymbolicLink()) {
    const target = move(await readlink(from))
    // A folder's link is a junction on Windows: a normal account may make no other (EPERM).
    return symlink(target, to, await stat(from).then(found => found.isFile(), () => false) ? 'file' : directoryLinkType(target))
  }
  if (entry.isDirectory()) {
    await mkdir(to, { mode: 0o700 })
    for (const name of await readdir(from)) await copy(path.join(from, name), path.join(to, name), move)
    // Last: a read-only folder takes no children.
    return chmod(to, entry.mode & 0o777)
  }
  // A socket or a pipe is its process's, not data.
  if (!entry.isFile()) return
  await copyFile(from, to, constants.COPYFILE_FICLONE)
  const time = new Date(Math.floor(entry.mtimeMs))
  await utimes(to, time, time)
}

async function removeTree(target: string): Promise<void> {
  const entry = await lstat(target).catch(() => null)
  if (entry?.isDirectory()) {
    await chmod(target, 0o700)
    for (const name of await readdir(target)) await removeTree(path.join(target, name))
  }
  await rm(target, { recursive: true, force: true })
}

/** Joins two lists of the same kind; where both name a thing, the newer list's word stays. */
async function join(from: string, to: string): Promise<void> {
  const [ours, theirs] = [await newest(from), await newest(to)]
  if (theirs < 0) return writeWhole(to, await readFile(from, 'utf8'), ours)
  const [older, newer] = ours > theirs ? [to, from] : [from, to]
  const a = await readJson<object>(older), b = await readJson<object>(newer)
  await writeWhole(to, JSON.stringify(Array.isArray(a) && Array.isArray(b) ? [...new Set([...b as unknown[], ...a as unknown[]])] : { ...a, ...b }, null, 2), Math.max(ours, theirs))
}

/** The agents of `account` as its process left them. Its rows in the computer's roster are older copies, unless that roster was written since. */
async function returnAgents(accountHome: string, home: string, account: string): Promise<void> {
  const from = path.join(accountHome, 'agents.json'), to = path.join(home, 'agents.json')
  if (!existsSync(from)) return
  const own = await readJson<Roster>(from), all = existsSync(to) ? await readJson<Roster>(to) : { ...own, agents: [] }
  const [ours, theirs] = [await newest(from), await newest(to)]
  const has = (rows: LocalAgentRecord[]) => (row: LocalAgentRecord) => rows.some(other => other.gugu_user_id === row.gugu_user_id)
  const agents = ours > theirs
    ? [...all.agents.filter(row => agentOwnerUserId(row) !== account && !has(own.agents)(row)), ...own.agents]
    : [...all.agents, ...own.agents.filter(row => !has(all.agents)(row))]
  await writeWhole(to, JSON.stringify({ ...all, agents }, null, 2), Math.max(ours, theirs))
}

/** Seals an account's saved keys with the system's protection; returns what each one that could not be is for. */
function resealKeys(directory: string, accountHome: string, home: string, storage: SafeStorage): string[] {
  const keyFile = path.join(directory, 'task-host-secret.key'), database = path.join(directory, CURRENT_DB_FILENAME)
  if (!existsSync(database)) return []
  const db = new DatabaseSync(database)
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'app_secrets'").get()) return []
    // The skill library names its skills by their full path.
    const inJson = (value: string) => JSON.stringify(value).slice(1, -1)
    db.prepare("UPDATE kv SET value = replace(value, ?, ?) WHERE key LIKE 'skill-library:%'").run(inJson(accountHome + path.sep), inJson(home + path.sep))
    // Linux without a keyring falls back to a key everyone can read: the app keeps no secret that way (encrypted-app-secrets-store.ts).
    const usable = storage.isEncryptionAvailable() && !(process.platform === 'linux' && storage.getSelectedStorageBackend() === 'basic_text')
    const lost: string[] = []
    for (const { key, secret } of db.prepare('SELECT key, secret FROM app_secrets').all() as { key: string; secret: string }[]) {
      const sealed = Buffer.from(secret, 'base64')
      try {
        if (!usable) throw new Error('no system keychain')
        let text: string
        try {
          const opened = createDecipheriv('aes-256-gcm', readFileSync(keyFile), sealed.subarray(0, 12), { authTagLength: 16 })
          opened.setAuthTag(sealed.subarray(12, 28))
          text = Buffer.concat([opened.update(sealed.subarray(28)), opened.final()]).toString('utf8')
        } catch {
          // Sealed by the system already: before the account had its process, or by a return cut short.
          storage.decryptString(sealed)
          continue
        }
        db.prepare('UPDATE app_secrets SET secret = ? WHERE key = ?').run(storage.encryptString(text).toString('base64'), key)
      } catch {
        // The name Settings shows it under, else the service it is for.
        const used = db.prepare("SELECT CASE WHEN json_valid(meta) THEN json_extract(meta, '$.displayName') END name, provider_id FROM provider_accounts WHERE credential_ref = ?").get(key) as { name: string | null; provider_id: string } | undefined
        lost.push(used?.name || (used?.provider_id ?? key).split(':').at(-1)!)
      }
    }
    return lost
  } finally { db.close() }
}

async function returnAccount(account: string, { userData, home, storage }: { userData: string; home: string; storage: SafeStorage }): Promise<string[]> {
  const directory = path.join(userData, 'accounts', account), accountHome = path.join(directory, 'home')
  // Its terminals outlive the process, in a tmux server nothing asks any more.
  const env = { ...process.env, GUGU_SERVER_HOME: path.join(userData, 'account-processes') }
  applyAccountEnv(account, env, directory, directory)
  await killAccountTmuxServer(env)

  const lost: string[] = []
  const move = (target: string) => {
    if (!path.isAbsolute(target)) return target
    for (const [old, now] of [[accountHome, home], [directory, userData]]) {
      const inside = path.relative(old, target)
      if (!inside.startsWith('..') && !path.isAbsolute(inside)) return path.join(now, inside)
    }
    return target
  }
  async function bring(fromRoot: string, toRoot: string, relative: string, depth: number): Promise<void> {
    const from = path.join(fromRoot, relative), to = path.join(toRoot, relative)
    if (joined(relative)) return join(from, to)
    if (depth > 1 && (await lstat(from)).isDirectory()) {
      for (const name of await readdir(from)) await bring(fromRoot, toRoot, path.join(relative, name), depth - 1)
      return
    }
    const there = await newest(to)
    // A copy made on the way into the account's home has its original's time, to the rounding of the file system.
    if (there >= 0 && await newest(from) <= there + 1000) return
    if (process.platform === 'darwin' && path.dirname(relative) === path.join('harness-connections', 'claude')) {
      // macOS keeps Claude's sign-in in the keychain, under the full path of its folder.
      const store = createClaudeCredentialStore(), at = (root: string) => ({ root: path.join(root, '.claude'), suffixed: true })
      try {
        const signIn = await store.read(at(from))
        if (signIn) await store.write(at(to), signIn)
      } catch { lost.push('Claude') }
    }
    await removeTree(to + PARTIAL)
    await mkdir(path.dirname(to), { recursive: true, mode: 0o700 })
    await copy(from, to + PARTIAL, move)
    if (there >= 0) {
      const kept = path.join(toRoot, REPLACED, relative)
      await removeTree(kept)
      await mkdir(path.dirname(kept), { recursive: true, mode: 0o700 })
      await rename(to, kept)
    }
    await rename(to + PARTIAL, to)
  }
  await returnAgents(accountHome, home, account)
  for (const name of await children(accountHome)) if (!LEFT_IN_HOME.has(name)) await bring(accountHome, home, name, name === 'skill-library' ? 3 : 2)
  for (const name of await children(directory)) {
    const depth = joined(name) ? 1 : USER_DATA[name as keyof typeof USER_DATA]
    if (depth) await bring(directory, userData, name, depth)
  }
  return [...lost, ...resealKeys(directory, accountHome, home, storage)]
}

/** Null when no account had a process of its own on this computer, or all of it came back before. */
export async function returnAccountData(where: { userData: string; home: string; storage: SafeStorage }): Promise<AccountDataReturn | null> {
  const accounts = path.join(where.userData, 'accounts'), started = Date.now()
  const homes = (await children(accounts)).filter(name => existsSync(path.join(accounts, name, 'home', MARKER)))
  if (!homes.length) return null
  const lostKeys: string[] = []
  try {
    for (const account of homes) {
      if (!holdDirectory(path.join(accounts, account))) throw new Error('This account is still running in another Gugu process. Quit Gugu everywhere, then open it again.')
    }
    for (const account of homes) lostKeys.push(...await returnAccount(account, where))
    // The window starts in the account it shows; the accounts' processes noted theirs in their own homes.
    const shown = await readHumanAuthSession({ GUGU_HOME: where.home })
    if (shown) await writeWhole(path.join(where.home, 'device-runtime-owner.json'), JSON.stringify({ owner_user_id: shown.user_id }), Date.now())
    for (const account of homes) await rename(path.join(accounts, account, 'home', MARKER), path.join(accounts, account, 'home', RETURNED))
  } finally {
    for (const account of homes) releaseDirectory(path.join(accounts, account))
  }
  return { accounts: homes.length, ms: Date.now() - started, lostKeys: [...new Set(lostKeys)] }
}
