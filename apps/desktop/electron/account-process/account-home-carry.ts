import { closeSync, constants, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { chmod, copyFile, link, lstat, mkdir, readdir, readlink, rename, rm, stat, symlink, utimes } from 'node:fs/promises'
import path from 'node:path'
import { agentOwnerUserId, readDeviceRuntimeOwner, type LocalAgentRecord } from '@gugu/core'
import { directoryLinkType } from '@gugu/session-core/agents/plugins/helpers'
import { HOME, homePath } from '@gugu/core/local/state/localData'

/**
 * @@@account-home-carry - An account's process keeps its agents, their sign-ins and its private data in its own home
 * (`accounts/<id>/home`, server-layout.ts applyAccountEnv). A computer that ran its accounts in the window kept them in
 * the machine's home (GUGU_HOME), where no account process reads them: without this, every agent made before is missing
 * from the account's roster and its sessions do not open.
 * Before an account's process first starts, the window carries over what of the machine's home is the account's:
 * - the roster rows it owns (or, unrecorded, the rows of the account the machine last ran for), with the sign-in
 *   (`runtime-sessions/<agent>.json`) of each;
 * - everything else, but what the one list of local data says is not an account's (`HOME`, local/state/localData.ts), and
 *   another account's own folder (`file-revisions/<account>`).
 * A file is copied only where the account's home has none, and appears there whole (copied to `PARTIAL`, the carry's one
 * file of its own at the top of that home, then renamed), so a carry cut short runs again to the same end, and whatever
 * is in the account's home already stays. The marker written last says the carry is done; the machine's home is left as
 * it was (the window and other accounts still read it).
 * The other half, what the window kept in its own data folder, is window-data-carry.ts. Once nobody comes from a build that
 * ran accounts in the window, both files go, with their calls.
 * The account's process starts only once it is done: it opens the roster and the sign-ins as it starts. The window stays
 * responsive meanwhile (the copy is not on its thread), and it reports what it copied and how long that took.
 */
export const MARKER = '.machine-home-carried'
const PARTIAL = '.machine-home-carrying'
/** When the account's home was carried, as the marker says: a restored backup makes every file's own time new. */
export const carriedAt = (accountHome: string) => Date.parse(readFileSync(path.join(accountHome, MARKER), 'utf8').trim()) || statSync(path.join(accountHome, MARKER)).mtimeMs
// The roster and the sign-ins are carried agent by agent, below; the files store with the window's data.
export const MACHINE = new Set<string>([...Object.entries(HOME).filter(([, owner]) => owner !== 'account').map(([name]) => name), 'file-store', MARKER, PARTIAL])
export const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Roster = { agents: LocalAgentRecord[] } & Record<string, unknown>

export function readRoster(file: string): Roster | null {
  if (!existsSync(file)) return null
  const roster = JSON.parse(readFileSync(file, 'utf8')) as Roster
  if (!Array.isArray(roster.agents)) throw new Error(`Invalid agent roster: ${file}`)
  return roster
}

/** On the disk itself: a marker written after it never stands for something a power cut took. */
export function flush(at: string): void {
  let fd: number
  // Windows opens no folder, and no read-only file for writing.
  try { fd = openSync(at, process.platform === 'win32' ? 'r+' : 'r') } catch (error) { if (process.platform === 'win32') return; throw error }
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

export function writeWhole(file: string, text: string): void {
  writeFileSync(`${file}.next`, text, { mode: 0o600 })
  flush(`${file}.next`)
  renameSync(`${file}.next`, file)
  flush(path.dirname(file))
}

export const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'))

export const present = (file: string): Promise<boolean> => lstat(file).then(() => true, (error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') return false
  throw error
})

/** The account was left while its data was being carried: the next start goes on. */
export class CarryStoppedError extends Error {}

export type Copy = {
  /** Where a file is until it is whole; one at a time. */
  partial: string
  /** An absolute link into one of these leads to the account's copy of it. */
  moves: { from: string, to: string, carried: (name: string) => boolean }[]
  skip?: (from: string) => boolean
  /** One file under two names: only for what nobody writes to in place. */
  hardLink?: (from: string) => boolean
  durable?: boolean
  stopped?: () => boolean
}

/**
 * Copies `from` to `to`, where that has none. Returns the bytes copied.
 * The window goes on writing there meanwhile (a file written whole has a temporary name first): what is gone by the time
 * it is read is no longer the machine's, and nothing is carried for it.
 */
export async function carry(copy: Copy, from: string, to: string): Promise<number> {
  try {
    return await carryEntry(copy, from, to)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !await present(from)) return 0
    throw error
  }
}

export async function carryEntry(copy: Copy, from: string, to: string): Promise<number> {
  if (copy.stopped?.()) throw new CarryStoppedError()
  if (copy.skip?.(from)) return 0
  const entry = await lstat(from)
  if (entry.isDirectory()) {
    const made = !await present(to)
    if (made) await mkdir(to, { mode: 0o700 })
    let bytes = 0
    for (const child of await readdir(from)) bytes += await carry(copy, path.join(from, child), path.join(to, child))
    // Last: a read-only folder takes no children.
    if (made) await chmod(to, entry.mode & 0o777)
    if (copy.durable) flush(to)
    return bytes
  }
  if (await present(to)) return 0
  if (entry.isSymbolicLink()) {
    const link = await readlink(from)
    // An absolute link to something carried (an imported skill on Windows, skill-library/publish.ts) leads to the account's copy.
    const target = path.isAbsolute(link) ? copy.moves.flatMap(move => {
      const inside = path.relative(move.from, link)
      return !path.isAbsolute(inside) && !inside.startsWith('..') && move.carried(inside.split(path.sep)[0]!) ? [path.join(move.to, inside)] : []
    })[0] ?? link : link
    // A folder's link is a junction on Windows: a normal account may make no other (EPERM).
    const file = await stat(from).then(found => found.isFile(), () => false)
    await symlink(target, to, file ? 'file' : directoryLinkType(target))
    return 0
  }
  // A socket or a pipe is its process's, not data.
  if (!entry.isFile()) return 0
  if (copy.hardLink?.(from) && await link(from, to).then(() => true, () => false)) return 0
  await rm(copy.partial, { force: true })
  await copyFile(from, copy.partial, constants.COPYFILE_FICLONE)
  await utimes(copy.partial, entry.atime, entry.mtime).catch(() => undefined)
  if (copy.durable) flush(copy.partial)
  await rename(copy.partial, to)
  return entry.size
}

export type HomeCarry = { agents: number, bytes: number, ms: number }

/** What it carried, or null when the account's home was carried before. An account that never ran in the window (not
 * `older`) has nothing here but the computer's own id: it starts as on a new computer, and connects its own tools. Where
 * that is not known (null), it gets no more than that and no marker: the next start decides. */
export async function carryMachineHome(machineHome: string, accountHome: string, accountId: string, older: () => boolean | null, stopped?: () => boolean): Promise<HomeCarry | null> {
  if (existsSync(path.join(accountHome, MARKER))) return null
  const started = Date.now(), known = older()
  let agents = 0, bytes = 0
  mkdirSync(accountHome, { recursive: true, mode: 0o700 })
  const copy: Copy = { partial: path.join(accountHome, PARTIAL), stopped,
    moves: [{ from: machineHome, to: accountHome, carried: name => !MACHINE.has(name) }],
    // Another account's folder (named by its id) stays.
    skip: from => path.dirname(from) === homePath(machineHome, 'file-revisions') && ACCOUNT_ID.test(path.basename(from)) && path.basename(from) !== accountId }
  if (existsSync(machineHome) && path.resolve(machineHome) !== path.resolve(accountHome)) {
    const machineRoster = readRoster(homePath(machineHome, 'agents.json'))
    if (machineRoster) {
      const lastOwner = readDeviceRuntimeOwner({ ...process.env, GUGU_HOME: machineHome })
      const ours = machineRoster.agents.filter(agent => (agentOwnerUserId(agent) || lastOwner) === accountId)
      const file = homePath(accountHome, 'agents.json')
      const own = readRoster(file) ?? { ...machineRoster, agents: [] }
      const kept = new Set(own.agents.map(agent => agent.gugu_user_id))
      const added = ours.filter(agent => !kept.has(agent.gugu_user_id))
      agents = added.length
      if (added.length || !existsSync(file)) writeWhole(file, JSON.stringify({ ...own, agents: [...own.agents, ...added] }, null, 2))
      for (const agent of ours) {
        const signIn = path.join('runtime-sessions', `${agent.gugu_user_id}.json`)
        if (!existsSync(path.join(machineHome, signIn))) continue
        mkdirSync(homePath(accountHome, 'runtime-sessions'), { recursive: true, mode: 0o700 })
        await carry(copy, path.join(machineHome, signIn), path.join(accountHome, signIn))
      }
    }
    const carried = known ? (name: string) => !MACHINE.has(name) : (name: string) => name === 'machine-id'
    for (const name of await readdir(machineHome)) {
      if (carried(name)) bytes += await carry(copy, path.join(machineHome, name), path.join(accountHome, name))
    }
  }
  if (known !== null) writeFileSync(path.join(accountHome, MARKER), `${new Date().toISOString()}\n`)
  return { agents, bytes, ms: Date.now() - started }
}
