import Database from 'better-sqlite3'
import { constants, createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { copyFile, link, lstat, mkdir, readdir, rename, rm, statfs } from 'node:fs/promises'
import path from 'node:path'
import { agentOwnerUserId, readDeviceRuntimeOwner } from '@gugu/core'
import { dataPath, homePath, type DataName } from '@gugu/core/local/state/localData'
import { accountBrowserPrefix, renamedBrowserPartitionDir } from '../../src/session/shared/browser'
import { appPartitionPrefix, renamedAppPartitionDir } from '../../src/session/shared/extensions/partition'
import { shortId } from '../../src/session/shared/short-id'
import { BROUGHT_APP_SOURCES, SESSION_ARCHIVE_DIR, SESSION_JOURNAL_DIR } from '../../shared/session-layout'
import {
  ANTIGRAVITY_TOKEN, antigravitySignInSaved, APP_INSTALL_DIRECTORIES, APP_INSTALL_DIRECTORY, BACKEND_SESSION_PREFIX, claudeIdentityAt,
  codexAuthIdentity, createClaudeCredentialStore, CURRENT_DB_FILENAME, decodeTmuxSessionName, defaultTmuxBackendDeps, mergeAccount, oauthIsOlder,
  oauthOf, readAccountAt, RENAMED_FROM_DB_FILENAME, TMUX_SESSION_PREFIX, vaultAt, withOauth, type ClaudeCredentialStore,
} from '../sessionpage/host-api/account-data'
import { ACCOUNT_ID, carriedAt, carry, carryEntry, CarryStoppedError, flush, MACHINE, MARKER, present, readJson, readRoster, writeWhole, type Copy } from './account-home-carry'

/**
 * @@@window-data-carry - The other half of what an account had while its sessions ran in the window: what the window kept
 * in its own data folder (its Apps with their data and sources, the attachments of its sessions, the sign-ins of its
 * connections, what pages saved in the built-in browser and in Apps), and the machine's files store. An account's process
 * reads only `accounts/<id>`. Whatever the account has stays; what it lacks is copied; the window's stays as it was.
 * - Only an account that used this computer before its accounts had processes gets any (`usedBefore`); of what pages saved,
 *   also one that came after: they were the computer's for longer.
 * - Nothing here keeps the account from starting, or one thing from the next. What could not be brought (an unreadable file
 *   or folder, a full disk) is named in the marker by its path, and only that is tried again at the next starts: nothing
 *   the person removes later comes back.
 * - Apps and the files store were everyone's on the computer: each account gets them. A connection's sign-in goes to the
 *   account whose sessions list it, the terminal's to the one the window last ran for, and the websites' to the one signed
 *   in when they were separated: of two copies, the first one renewed ends the other.
 */
const CARRIED = '.window-data-carried'
const CARRYING = '.window-data-carrying'
const BEFORE = 'accounts-before.json'
/** Put in every new account by itself (first-run-apps.ts); its record does not say which, only that all of them went in. */
const FIRST_RUN_APPS = ['computer-use', 'office', 'workspace']
const TERMINAL = 'managed-native'
const PERSIST = 'persist:'
const MB = 1024 * 1024

async function namesIn(directory: string): Promise<string[]> {
  return await present(directory) ? readdir(directory) : []
}

const accountsIn = async (windowData: string) => (await namesIn(dataPath(windowData, 'accounts'))).filter(name => ACCOUNT_ID.test(name))

/** A record of the carry's own, or null: none yet, or damaged. */
const recordAt = <T>(file: string): T | null => { try { return readJson(file) as T } catch { return null } }

/** Only what is not there is false: what cannot be read throws, and never counts as missing. */
const there = (file: string): boolean => statSync(file, { throwIfNoEntry: false }) !== undefined

/** When a folder was made; null where the disk does not say. */
const madeAt = (folder: string): number | null => statSync(folder, { throwIfNoEntry: false })?.birthtimeMs || null

/** `signedIn`: when this build first started; '' for none. Not in a record of a build whose accounts shared what pages saved. */
type Before = { accounts: string[], since: number | null, signedIn?: string }
/** What this start found, for when the disk took no record of it. */
let found: { windowData: string, before: Before } | null = null
function accountsBefore(windowData: string): Before | null {
  const kept = recordAt<Before>(dataPath(windowData, BEFORE))
  return Array.isArray(kept?.accounts) ? kept : found?.windowData === windowData ? found.before : null
}

/**
 * Kept once, when this build first starts and before anyone signs in: the accounts this computer has, and when the first of
 * them had a process (null: they have them from now on). From then on an account's folder does not say it is an older one.
 * Made again at a later start only where there is none to read. An account that came in between is not in it: either one
 * has had a process by then, or its folder, made for a process that never ran, has no sessions database. Where one of the
 * folders cannot be read there is no list: it would take that account for a new one, or a new one for older.
 * Says whether the one signed in is in it for that alone: it has no folder yet, its sessions being still the shared ones.
 * Once any account has a database of its own the shared ones were split, and one without a folder is new.
 */
export function keepAccountsBefore(windowData: string, signedIn: string): boolean {
  const file = dataPath(windowData, BEFORE)
  const kept = recordAt<Before>(file)
  if (Array.isArray(kept?.accounts)) {
    if (kept.signedIn === undefined) writeWhole(file, JSON.stringify({ ...kept, signedIn }))
    return false
  }
  const folder = dataPath(windowData, 'accounts'), folders = there(folder) ? readdirSync(folder).filter(name => ACCOUNT_ID.test(name)) : []
  const homes = folders.map(id => path.join(folder, id, 'home')).filter(home => there(path.join(home, MARKER)))
  const since = homes.length ? Math.min(...homes.map(home => Math.min(carriedAt(home), madeAt(home) ?? Infinity))) : null
  const accounts = folders.filter(id => databaseIn(path.join(folder, id)))
  const bySignIn = signedIn !== '' && !folders.includes(signedIn) && !accounts.length
  if (bySignIn) accounts.push(signedIn)
  found = { windowData, before: { accounts, since, signedIn } }
  writeWhole(file, JSON.stringify(found.before))
  return bySignIn
}

const databaseIn = (accountData: string) => [CURRENT_DB_FILENAME, RENAMED_FROM_DB_FILENAME].map(name => path.join(accountData, name)).find(there)

function readDatabase<T>(accountData: string, read: (db: Database.Database, has: (table: string) => boolean) => T): T | null {
  const file = databaseIn(accountData)
  if (!file) return null
  const db = new Database(file, { readonly: true })
  try {
    return read(db, table => db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table) !== undefined)
  } finally { db.close() }
}

/** Whether the account used this computer while its accounts' sessions ran in the window. Any one sign says so. Null: none
 * does, and one could not be read, or which accounts were here before is not known. An account without a sessions database
 * is new all the same, and is marked so before its process makes one: a list made later would have it among the older. */
export function usedBefore(windowData: string, machineHome: string, accountId: string): boolean | null {
  const before = accountsBefore(windowData), { accounts, since } = before ?? { accounts: [], since: null }
  const signs = [
    // The shared sessions were split only now: whoever they were found to belong to.
    () => recordAt<{ found?: string[] }>(path.join(windowData, 'legacy-session-data', 'summary.json'))?.found?.includes(accountId),
    () => readRoster(homePath(machineHome, 'agents.json'))?.agents.some(agent => agentOwnerUserId(agent) === accountId),
    ...since === null ? [() => accounts.includes(accountId)] : [
      // Its folder was there before the first process (made with it, the two are moments apart). A folder restored or copied
      // from another disk is as new as the copy: then an agent, above, or a session from before says it.
      () => (madeAt(dataPath(windowData, 'accounts', accountId)) ?? Infinity) < since - 60_000,
      // Messages do not tell: a new account's older ones come from the server.
      () => readDatabase(dataPath(windowData, 'accounts', accountId), (db, has) => has('sessions')
        && db.prepare("SELECT 1 FROM sessions WHERE datetime(created_at) < datetime(?, 'unixepoch')").get(since / 1000) !== undefined),
    ],
  ]
  let unread = false
  const attempt = (sign: () => boolean | undefined | null) => { try { return sign() } catch { unread = true; return false } }
  if (signs.some(attempt)) return true
  const isNew = before !== null || attempt(() => !databaseIn(dataPath(windowData, 'accounts', accountId)))
  return isNew && !unread ? false : null
}

type Reading = { bytes: number, stamps: Map<string, string>, largest: { file: string, size: number } }

/** Each file under `at` as it is now: two readings are equal when nothing was written in between. Links are not followed. */
async function reading(at: string, skip: Copy['skip'], under = '', found: Reading = { bytes: 0, stamps: new Map(), largest: { file: '', size: 0 } }): Promise<Reading> {
  const entry = await lstat(at, { bigint: true }), size = Number(entry.size)
  if (skip?.(at)) return found
  if (entry.isDirectory()) for (const name of await readdir(at)) await reading(path.join(at, name), skip, path.join(under, name), found)
  if (!entry.isFile()) return found
  found.bytes += size
  found.stamps.set(under, `${entry.ino}:${size}:${entry.mtimeNs}`)
  if (size > found.largest.size) found.largest = { file: at, size }
  return found
}
const sameReading = (a: Reading, b: Reading) => a.stamps.size === b.stamps.size && [...a.stamps].every(([file, stamp]) => b.stamps.get(file) === stamp)

type From = {
  windowData: string
  accountData: string
  machineHome: string
  accountId: string
  warn: (message: string, detail: Record<string, unknown>) => void
  stopped?: () => boolean
  claude?: ClaudeCredentialStore
}

/**
 * Ends the terminals the account's sessions still have in the window's tmux server, before anything is copied: its process
 * has a server of its own and sees none of them, they would go on writing to what is copied here, and a Codex one holds its
 * session, so that the agent does not open. Once, at the account's first carry. Known by the names Gugu gave them and the
 * account's own sessions: another Gugu of the same person may be using the same server.
 */
export async function endWindowTerminals(accountData: string, tmux = defaultTmuxBackendDeps): Promise<number> {
  if (!tmux.ownServer() || existsSync(path.join(accountData, CARRIED))) return 0
  const own = new Set(readDatabase(accountData, (db, has) => ['sessions', 'workspaces'].filter(has).flatMap(table => db.prepare(`SELECT id FROM ${table}`).pluck().all() as string[])))
  const panes = await tmux.tmux(['list-panes', '-a', '-F', '#{session_name} #{pane_pid}'])
    .catch((error: unknown) => /no server running|No such file or directory/i.test(String(error)) ? '' : Promise.reject(error))
  // `gugu-<project:scope:leaf>`, and the engine behind it under the same name (tmux-backend.ts).
  const running = panes.split('\n').map(line => line.trim().split(' ')).map(([name = '', pid]) => ({ name, group: Number(pid) }))
    .filter(({ name, group }) => group > 1 && own.has(decodeTmuxSessionName(name.replace(BACKEND_SESSION_PREFIX, TMUX_SESSION_PREFIX))?.split(':')[1] ?? ''))
  for (const { name } of running) await tmux.tmux(['kill-session', '-t', name]).catch(() => undefined)
  const alive = () => running.filter(({ group }) => tmux.isGroupAlive(group))
  const gone = async (ms: number) => { for (let waited = 0; waited < ms && alive().length; waited += 50) await tmux.sleep(50) }
  await gone(5_000)
  for (const { group } of alive()) tmux.signalGroup(group, 'SIGKILL')
  await gone(1_000)
  if (alive().length) throw new Error(`${alive().length} of ${running.length} are still running`)
  return running.length
}

/** What it brought and what it could not, or null when there was nothing to do. */
export async function carryWindowData(from: From): Promise<{ carried: string[], left: string[], ms: number } | null> {
  const started = Date.now(), { windowData, accountData, machineHome, accountId } = from, marker = path.join(accountData, CARRIED)
  // A damaged marker says it was done, not what was left: nothing is, or what the person removed would come back.
  const kept = existsSync(marker) ? recordAt<{ left: string[], pages?: true }>(marker) ?? { left: [], pages: true } : null
  if (kept?.left.length === 0 && kept.pages) return null
  const older = !kept && usedBefore(windowData, machineHome, accountId)
  // Whoever ran here without this mark used the computer's pages, a newer account too: one new to this build has no database.
  const pages = !kept?.pages && (older || databaseIn(accountData) !== undefined)
  const before = kept && [...kept.left, ...pages ? ['Partitions'] : []]
  const by = carrier(from, before)
  if (older === null) {
    from.warn('nothing brought, nothing taken out and nothing marked: whether this account was here before is not known; the next start tries again', { name: BEFORE })
    return null
  }
  if (before || older) {
    await bringConnections(by)
    await bringApps(by)
    await bringAttachments(by)
    await by.attempt('file-store', () => bringFiles(by))
  }
  if (before || pages) await bringPages(by)
  if (!older) await by.attempt('others', () => dropOthersSignIns(by))
  await by.attempt('vault', () => dropOthersVaultSync(by))
  writeWhole(marker, JSON.stringify({ at: new Date().toISOString(), left: by.left, pages: true }))
  return { carried: by.carried, left: by.left, ms: Date.now() - started }
}

type Carrier = ReturnType<typeof carrier>
/** `before`: what earlier starts could not bring, by its path; only that, and what is under it, is tried. */
function carrier({ windowData, accountData, machineHome, accountId, warn, stopped, claude = createClaudeCredentialStore() }: From, before: string[] | null) {
  const accountHome = path.join(accountData, 'home'), partial = path.join(accountData, CARRYING)
  const moved = new Set<string>(['apps', 'app-sources', 'extension-data', 'harness-connections'] satisfies DataName[])
  const copy: Copy = { partial: `${partial}.file`, stopped, durable: true, moves: [
    { from: windowData, to: accountData, carried: name => moved.has(name) },
    { from: machineHome, to: accountHome, carried: name => !MACHINE.has(name) },
  ] }
  const carried: string[] = [], left: string[] = []
  // What an earlier start left of a partition is named as it was then; its folder has been renamed since.
  before &&= before.map(one => one.replace(/(?<=^Partitions\/).+/, name => renamedBrowserPartitionDir(name) ?? renamedAppPartitionDir(name) ?? name))
  const wanted = (name: string) => !before || before.some(one => one === name || name.startsWith(`${one}/`))
  function leave(names: string[], error: unknown): void {
    if (error instanceof CarryStoppedError) throw error
    left.push(...names)
    warn('could not bring this from the window; it is tried again at the next start', { name: names.join(', '), error: String(error) })
  }
  /** Known before copying, so that what does not fit fails at once and leaves the disk to the sessions. */
  async function roomFor({ bytes, largest }: Reading): Promise<void> {
    const { bavail, bsize } = await statfs(accountData)
    if (bytes < 10 * MB || bytes + 1024 * MB < bavail * bsize) return
    // Copies that share their blocks take none.
    if (!await copyFile(largest.file, partial, constants.COPYFILE_FICLONE_FORCE).then(() => true, () => false)) throw new Error('Not enough free disk space')
  }
  /** Copies `from` aside. The terminals were ended before; what something still writes to is left for the next start. */
  async function copyAside(from: string, how: Partial<Copy>): Promise<void> {
    const now = await reading(from, how.skip)
    await roomFor(now)
    await rm(partial, { recursive: true, force: true })
    await carryEntry({ ...copy, ...how }, from, partial)
    if (!sameReading(now, await reading(from, how.skip))) throw new Error('It is being written to')
    const made = await reading(partial, undefined)
    if (made.bytes !== now.bytes || made.stamps.size !== now.stamps.size) throw new Error('The copy is not whole')
  }
  return {
    windowData, accountData, machineHome, accountHome, accountId, warn, claude, before, partial, copy, carried, left, roomFor,
    lastAccount: readDeviceRuntimeOwner({ ...process.env, GUGU_HOME: machineHome }) === accountId,
    inWindow: (name: DataName, ...rest: string[]) => dataPath(windowData, name, ...rest),
    inAccount: (name: DataName, ...rest: string[]) => dataPath(accountData, name, ...rest),
    /** One thing brought or left for the next start; it never keeps the others back. */
    async attempt(name: string, bring: () => Promise<boolean>): Promise<void> {
      if (!wanted(name)) return
      try {
        if (await bring()) carried.push(name)
      } catch (error) {
        leave([name], error)
      }
      for (const rest of [partial, copy.partial]) await rm(rest, { recursive: true, force: true }).catch(() => undefined)
    },
    /** What there is under `name`, each to be attempted by itself. When that cannot be read, `name` is left, or what was of it. */
    async listed(name: string, list: () => string[] | Promise<string[]>): Promise<string[]> {
      const names = wanted(name) ? [name] : before!.filter(one => one.startsWith(`${name}/`))
      try { return names.length ? await list() : [] } catch (error) { leave(names, error); return [] }
    },
    /** Whole or not at all: copied aside, then renamed over nothing, or an empty folder; `first` right before that. */
    async whole(from: string, to: string, how: Partial<Copy> = {}, first?: () => void): Promise<boolean> {
      if (!await present(from)) return false
      if (await present(to) && !((await lstat(to)).isDirectory() && !(await readdir(to)).length)) return false
      await copyAside(from, how)
      await mkdir(path.dirname(to), { recursive: true, mode: 0o700 })
      first?.()
      await rm(to, { recursive: true, force: true })
      await rename(partial, to)
      flush(path.dirname(to))
      return true
    },
  }
}

const liveRecord = (machineHome: string) => homePath(machineHome, 'agent-homes', 'claude', 'live-account.json')
type Live = { account?: string, connectionId?: string, identity?: string }
const claudeInUse = (machineHome: string): Live => existsSync(liveRecord(machineHome)) ? readJson(liveRecord(machineHome)) as Live : {}

/** Whether the terminal's Claude sign-in the window kept is another account's: that one has the same. */
async function terminalIsAnothers({ windowData, machineHome, accountId }: Carrier): Promise<boolean> {
  const claudeOf = (data: string) => claudeIdentityAt(dataPath(data, 'harness-connections', 'claude', TERMINAL, '.claude'))
  const identity = await claudeOf(windowData)
  if (!identity) return false
  const inUse = claudeInUse(machineHome)
  if (inUse.account && inUse.account !== accountId && inUse.connectionId === 'native' && inUse.identity === identity) return true
  for (const other of (await accountsIn(windowData)).filter(id => id !== accountId)) {
    if (await claudeOf(dataPath(windowData, 'accounts', other)) === identity) return true
  }
  return false
}

async function bringConnections(by: Carrier): Promise<void> {
  const added = await by.listed('harness-connections', () => readDatabase(by.accountData, (db, has) => has('provider_accounts')
    ? db.prepare('SELECT account_id FROM provider_accounts').pluck().all() as string[] : []) ?? [])
  if (by.left.includes('harness-connections')) return
  const signIns = {
    claude: async (source: string, target: string, id: string) => {
      if (!await bringClaude(by.claude, path.join(source, '.claude'), path.join(target, '.claude'))) return false
      // The account had opened without it and has made no other since: it claims Claude anew, now with this one.
      const { account, connectionId, identity } = claudeInUse(by.machineHome), claudeHome = homePath(by.machineHome, 'agent-homes', 'claude', '.claude')
      if (account === by.accountId && connectionId === (id === TERMINAL ? 'native' : id) && !identity && !await claudeIdentityAt(claudeHome)) {
        writeWhole(liveRecord(by.machineHome), JSON.stringify({ account: '', connectionId, identity }))
      }
      return true
    },
    codex: bringCodex, antigravity: bringAntigravity,
  }
  // Every account's store lists the terminal's (`native`), so the list does not say whose it is.
  const ours = async (provider: string, id: string) => id === TERMINAL || id === 'native'
    ? by.lastAccount && !(provider === 'claude' && await terminalIsAnothers(by)) : added.includes(id)
  for (const [provider, bringSignIn] of Object.entries(signIns)) {
    for (const id of await by.listed(`harness-connections/${provider}`, () => namesIn(by.inWindow('harness-connections', provider)))) {
      const source = by.inWindow('harness-connections', provider, id), target = by.inAccount('harness-connections', provider, id)
      if (id === 'managed-live-account.json' && provider === 'codex') {
        // Which connection the sign-in in the shared Codex home is of. Claude's is read where it is (claude-auth-slot.ts).
        await by.attempt(`harness-connections/${provider}/${id}`, async () => await ours(provider, String((readJson(source) as { connectionId?: unknown }).connectionId)) && by.whole(source, target))
      }
      if (id.endsWith('.json') || id === 'unrecognized-sign-ins') continue
      await by.attempt(`harness-connections/${provider}/${id}`, async () => {
        if (!(await lstat(source)).isDirectory() || !await ours(provider, id)) return false
        // The sign-in by itself, then the rest of the folder: a Claude connection's older sessions are in it.
        const brought = await bringSignIn(source, target, id)
        await by.roomFor(await reading(source, undefined))
        await mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
        return await carryEntry({ ...by.copy, skip: file => path.basename(file) === '.credentials.json' }, source, target) > 0 || brought
      })
    }
  }
}

async function bringApps(by: Carrier): Promise<void> {
  const firstRun = by.inAccount('first-run-apps.json')
  const own = recordAt<{ state: string, installed?: string[] }>(firstRun)
  const appsIn = (data: string) => path.join(data, APP_INSTALL_DIRECTORIES.findLast(name => existsSync(path.join(data, name))) ?? APP_INSTALL_DIRECTORY)
  const from = appsIn(by.windowData), to = appsIn(by.accountData)
  const entries = await by.listed('apps', () => namesIn(from)), records = entries.filter(name => /^\..+\.json$/.test(name))
  // A default App that went in and is not there now was removed by the person; one left out before was not.
  const removed = (name: string) => !by.before?.includes(`apps/${name}`) && (own?.state === 'done' ? FIRST_RUN_APPS : own?.installed ?? []).includes(name) && !existsSync(path.join(to, name))
  for (const id of entries.filter(name => !name.startsWith('.') && !removed(name))) {
    await by.attempt(`apps/${id}`, async () => {
      // The App itself last: until it is there, a carry cut short does all of this again.
      const data = await by.whole(by.inWindow('extension-data', id), by.inAccount('extension-data', id))
      if (await present(path.join(to, id))) return data
      await mkdir(to, { recursive: true })
      carryAppRecords(from, to, records, id, by.accountId)
      return by.whole(path.join(from, id), path.join(to, id), { durable: false })
    })
  }
  // After the Apps, or a carry cut short would take those still to come for removed. Without it, the account's process
  // takes the account for a new one and puts the default Apps in.
  if (!own && existsSync(from)) {
    await by.attempt('first-run-apps.json', async () => {
      // The window's says which Apps are there: not while they are still to come.
      if (by.left.includes('apps') || !await by.whole(by.inWindow('first-run-apps.json'), firstRun).catch(() => false)) writeWhole(firstRun, JSON.stringify({ state: 'existing' }))
      return true
    })
  }
  // An account that had its own source under the same id keeps it, and older agents go on in the window's. Written down as
  // each comes: afterwards one brought before a carry was cut short looks like the account's own.
  const list = by.inAccount('app-sources', BROUGHT_APP_SOURCES), known = recordAt<string[]>(list), brought = new Set(Array.isArray(known) ? known : [])
  for (const id of await by.listed('app-sources', () => namesIn(by.inWindow('app-sources')))) {
    await by.attempt(`app-sources/${id}`, async () => {
      const came = await by.whole(by.inWindow('app-sources', id), by.inAccount('app-sources', id), { durable: false }, () => writeWhole(list, JSON.stringify([...brought.add(id)])))
      if (!came && !brought.has(id)) by.warn('the account has a source of its own for this App; older agents go on in the one from before', { name: id, before: by.inWindow('app-sources', id) })
      return came
    })
  }
  await by.attempt('app-inbox-sources.json', () => by.whole(by.inWindow('app-inbox-sources.json'), by.inAccount('app-inbox-sources.json')))
}

type Attachment = { ref: { id: string }, source: { kind: string, storedPath: string } }
/** Its sessions' attachments and what was queued in them: the store is one, so its sessions say which are its. */
async function bringAttachments(by: Carrier): Promise<void> {
  const root = by.inWindow('acp-attachments'), target = by.inAccount('acp-attachments')
  if (!existsSync(root)) return
  const queues = await by.listed('acp-attachments', () => queuesOf(by, root))
  await by.attempt('acp-attachments', () => bringNamed(by, root, target, queues))
  // After what they name, and each by itself: one that came and was sent since does not come again with another.
  if (by.left.includes('acp-attachments')) return
  for (const file of queues) await by.attempt(`acp-attachments/${path.basename(file)}`, async () => {
    await mkdir(path.join(target, 'prompt-queues'), { recursive: true, mode: 0o700 })
    await carry(by.copy, path.join(root, file), path.join(target, file))
    return true
  })
}

async function bringNamed(by: Carrier, root: string, target: string, queues: string[]): Promise<boolean> {
  const indexOf = (folder: string) => existsSync(path.join(folder, 'index.json')) ? readJson(path.join(folder, 'index.json')) as Attachment[] : []
  const has = indexOf(target), known = new Set(has.map(one => one.ref.id))
  const named = (await accountsIn(by.windowData)).length === 1 ? null : await idsNamedIn(by.accountData, queues.map(file => path.join(root, file)))
  const added: Attachment[] = []
  await mkdir(path.join(target, 'objects'), { recursive: true, mode: 0o700 })
  for (const one of indexOf(root).filter(({ ref, source }) => source.kind === 'copy' && !known.has(ref.id) && (!named || named.has(ref.id)))) {
    const storedPath = path.join(target, 'objects', path.basename(one.source.storedPath))
    await carry(by.copy, one.source.storedPath, storedPath)
    if (await present(storedPath)) added.push({ ...one, source: { ...one.source, storedPath } })
  }
  if (added.length) writeWhole(path.join(target, 'index.json'), JSON.stringify([...has, ...added], null, 2))
  return added.length > 0
}

/** What was queued waits in its session and goes out ahead of the next message: right after the upgrade, not days after it. */
function queuesOf(by: Carrier, root: string): string[] {
  const sessions = readDatabase(by.accountData, (db, has) => has('sessions') ? db.prepare('SELECT id FROM sessions').pluck().all() as string[] : []) ?? []
  const queues = sessions.map(id => path.join('prompt-queues', `${encodeURIComponent(id)}.json`)).filter(name => existsSync(path.join(root, name)))
  if (!queues.length || Date.now() - carriedAt(by.accountHome) <= 24 * 60 * 60_000) return queues
  by.warn('left what was queued days ago where it was', { name: 'prompt-queues', count: queues.length })
  return []
}

async function bringFiles(by: Carrier): Promise<boolean> {
  const files = homePath(by.machineHome, 'file-store'), target = homePath(by.accountHome, 'file-store')
  if (!await present(files)) return false
  // Files here are only ever replaced, never written to, so one file serves both; but for those someone changed.
  const changed = path.join(files, '.changed')
  const hardLink = (file: string) => !file.startsWith(changed + path.sep), skip = (file: string) => file.endsWith('.part')
  await mkdir(target, { recursive: true, mode: 0o700 })
  const all = await reading(files, skip)
  if (all.largest.file && await link(all.largest.file, by.partial).then(() => false, () => true)) await by.roomFor(all)
  await carryEntry({ ...by.copy, durable: false, hardLink, skip }, files, target)
  return all.stamps.size > 0
}

/**
 * What pages saved, copied to where the account's own pages save (browser.ts, partition.ts): an App's as its data, for each
 * account; a website's sign-ins for the one signed in then; an isolated page's with its session. No page is open: they are
 * drawn once the account's process serves. What Chromium only caches stays behind.
 */
async function bringPages(by: Carrier): Promise<void> {
  const sessions = new Set(await by.listed('Partitions', () => readDatabase(by.accountData, (db, has) => has('sessions') ? db.prepare('SELECT id FROM sessions').pluck().all() as string[] : []) ?? []))
  const own = accountBrowserPrefix(by.accountId).slice(PERSIST.length)
  const computersApp = appPartitionPrefix(null).slice(PERSIST.length), ownApp = appPartitionPrefix(by.accountId).slice(PERSIST.length)
  const signedIn = accountsBefore(by.windowData)?.signedIn
  const places = new Set([...sessions].map(shortId))
  const target = (name: string): string | null => {
    if (name.startsWith(computersApp)) return `${ownApp}${name.slice(computersApp.length)}`
    // The computer's (browser.ts): `b-i-<session>`, `b-c-<chat>` (a page with no session), `b-p[-<profile>]`.
    const [, kind, rest = ''] = name.match(/^b-([icp])(?:-(.+))?$/) ?? []
    if (!kind) return null
    if (kind === 'i') return places.has(rest) ? `${own}i-${rest}` : null
    if (signedIn === undefined) throw new Error('Who was signed in could not be kept')
    if (signedIn !== by.accountId) return null
    // A chat's page goes as the websites' do, to the account's isolated page of that chat.
    return kind === 'c' ? `${own}i-${rest}` : `${own}p${rest && `-${rest}`}`
  }
  for (const name of await by.listed('Partitions', () => namesIn(by.inWindow('Partitions')))) {
    const from = by.inWindow('Partitions', name)
    await by.attempt(`Partitions/${name}`, async () => {
      const to = target(name)
      return to !== null && by.whole(from, by.inWindow('Partitions', to), { skip: file => path.dirname(file) === from && file.endsWith('Cache') })
    })
  }
}

/** An earlier carry took the other accounts' vault sync along; it goes where the machine's home has it. */
async function dropOthersVaultSync({ accountHome, machineHome, accountId, warn }: Carrier): Promise<boolean> {
  const sync = (home: string) => homePath(home, 'private', 'password-vault', 'v1', 'sync')
  let dropped = false
  for (const id of (await namesIn(sync(accountHome))).filter(name => ACCOUNT_ID.test(name) && name !== accountId)) {
    if (await present(path.join(sync(machineHome), id))) {
      await rm(path.join(sync(accountHome), id), { recursive: true })
      dropped = true
    } else warn('kept this, the computer has no other', { name: `vault sync ${id}` })
  }
  return dropped
}

/**
 * An earlier carry also gave an account that never ran in the window what the others had connected and been granted. Such a
 * copy goes while it is byte for byte what the computer's home still has: one used or made since may be the account's own.
 * Of a tool only its sign-in: the account's own connection may run the program that came along.
 */
async function dropOthersSignIns({ accountHome, machineHome, warn }: Carrier): Promise<boolean> {
  const unchanged = async (copy: string, original: string): Promise<boolean> => {
    if (!await present(original)) return false
    const [one, other] = [await lstat(copy), await lstat(original)]
    if (!one.isDirectory()) return one.isFile() && other.isFile() && one.size === other.size && readFileSync(copy).equals(readFileSync(original))
    for (const name of await readdir(copy)) if (!await unchanged(path.join(copy, name), path.join(original, name))) return false
    return other.isDirectory()
  }
  const entries = ['held-files.json', ...(await namesIn(homePath(accountHome, 'integration-tools'))).map(tool => path.join('integration-tools', tool, 'home'))]
  for (const name of ['platform-access', 'connection-operations', 'private-service-permissions', 'backups'] as const) {
    entries.push(...(await namesIn(homePath(accountHome, name))).map(entry => path.join(name, entry)))
  }
  const dropped: string[] = []
  for (const entry of entries) {
    if (!await present(path.join(accountHome, entry)) || !await unchanged(path.join(accountHome, entry), path.join(machineHome, entry))) continue
    await rm(path.join(accountHome, entry), { recursive: true })
    dropped.push(entry)
  }
  if (dropped.length) warn('took out what an earlier version had copied here from the other accounts', { name: dropped.join(', ') })
  return dropped.length > 0
}

/** Every id the account's own records name: its journals, the turns an earlier build kept in the database, and its queues. */
async function idsNamedIn(accountData: string, queues: string[]): Promise<Set<string>> {
  const ids = new Set<string>()
  const take = (text: string) => { for (const [id] of text.matchAll(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi)) ids.add(id) }
  for (const file of queues) take(readFileSync(file, 'utf8'))
  for (const folder of [SESSION_JOURNAL_DIR, SESSION_ARCHIVE_DIR]) {
    if (!existsSync(path.join(accountData, folder))) continue
    for (const file of await readdir(path.join(accountData, folder), { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue
      let tail = ''
      for await (const chunk of createReadStream(path.join(file.parentPath, file.name), { encoding: 'latin1', highWaterMark: MB })) {
        take(tail + chunk)
        tail = String(chunk).slice(-35)
      }
    }
  }
  readDatabase(accountData, (db, has) => {
    if (has('session_turns')) for (const data of db.prepare('SELECT data FROM session_turns').pluck().iterate()) take(String(data))
  })
  return ids
}

/** The App's entries in the records beside the Apps (grants, origin, on or off, dock, …), added to the account's. */
function carryAppRecords(from: string, to: string, records: string[], appId: string, accountId: string): void {
  for (const name of records) {
    const theirs = readJson(path.join(from, name)) as string[] | Record<string, unknown>, file = path.join(to, name)
    const own = existsSync(file) ? readJson(file) as typeof theirs : null
    if (Array.isArray(theirs)) {
      const list = own as string[] | null ?? []
      if (theirs.includes(appId) && !list.includes(appId)) writeWhole(file, JSON.stringify([...list, appId]))
      continue
    }
    // Keyed `<app>`, `<publisher>/<app>` or `<owner>/<publisher>/<app>`; the default opener of a file kind names its App's tab.
    const added = Object.entries(theirs).filter(([key, value]) => {
      const parts = key.split('/')
      const mine = parts.at(-1) === appId && (parts.length < 3 || parts[0] === accountId)
      return (mine || (typeof value === 'string' && value.startsWith(`${appId}.`))) && !Object.hasOwn(own ?? {}, key)
    })
    if (added.length) writeWhole(file, JSON.stringify({ ...own, ...Object.fromEntries(added) }))
  }
}

// A connection's sign-in, from its folder in the window's data to the account's: where that has none, or an older one of
// the same Claude or ChatGPT account. One made anew in the account's stays.
async function bringClaude(store: ClaudeCredentialStore, from: string, to: string): Promise<boolean> {
  const text = await store.read(vaultAt(from)), oauth = oauthOf(text), account = await readAccountAt(from)
  if (!oauth || !account) return false
  const own = await store.read(vaultAt(to)), ownOauth = oauthOf(own)
  if (ownOauth && (await claudeIdentityAt(to) !== account.identity || !oauthIsOlder(ownOauth, oauth))) return false
  // The sign-in last: cut short before it, the account still has none, or its older one, and this is done again.
  await mergeAccount(path.join(to, '.claude.json'), account.fields)
  await store.write(vaultAt(to), own === null ? text! : withOauth(own, oauth))
  return true
}

async function bringCodex(source: string, target: string): Promise<boolean> {
  const read = (folder: string) => {
    const file = path.join(folder, '.codex', 'auth.json')
    if (!existsSync(file)) return null
    const text = readFileSync(file, 'utf8'), auth = JSON.parse(text) as { last_refresh?: unknown }
    return { file, text, identity: codexAuthIdentity(auth), renewed: Date.parse(String(auth.last_refresh)) }
  }
  const saved = read(source), own = read(target)
  if (!saved?.identity || own?.identity && (own.identity !== saved.identity || !(saved.renewed > own.renewed))) return false
  const file = path.join(target, '.codex', 'auth.json')
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  writeWhole(file, saved.text)
  return true
}

async function bringAntigravity(source: string, target: string): Promise<boolean> {
  if (!await antigravitySignInSaved(path.join(source, '.gemini')) || await antigravitySignInSaved(path.join(target, '.gemini'))) return false
  const file = path.join(target, '.gemini', ANTIGRAVITY_TOKEN)
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  writeWhole(file, readFileSync(path.join(source, '.gemini', ANTIGRAVITY_TOKEN), 'utf8'))
  return true
}
