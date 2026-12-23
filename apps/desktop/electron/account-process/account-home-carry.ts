import { constants, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { chmod, cp, lstat, mkdir, readdir, readlink, rename, rm, stat, symlink } from 'node:fs/promises'
import path from 'node:path'
import { agentOwnerUserId, readDeviceRuntimeOwner, type LocalAgentRecord } from '@gugu/core'
import { AGENT_HOMES_DIRNAME } from '@gugu/session-core/agents/plugins'
import { directoryLinkType } from '@gugu/session-core/agents/plugins/helpers'

/**
 * @@@account-home-carry - An account's process keeps its agents, their sign-ins and its private data in its own home
 * (`accounts/<id>/home`, server-layout.ts applyAccountEnv). A computer that ran its accounts in the window kept them in
 * the machine's home (GUGU_HOME), where no account process reads them: without this, every agent made before is missing
 * from the account's roster and its sessions do not open.
 * Before an account's process first starts, the window carries over what of the machine's home is the account's:
 * - the roster rows it owns (or, unrecorded, the rows of the account the machine last ran for), with the sign-in
 *   (`runtime-sessions/<agent>.json`) of each;
 * - everything else, but what belongs to the machine (launchers, bridges, packages, devices), the caches, which can run to
 *   gigabytes and are fetched again on demand (`file-store`, `file-cache`, `attachments`, `device-reads`,
 *   `project-files`; the account closure counts the last three as caches too, desktop-account-closure.ts), and another
 *   account's own folder (`private/password-vault/v1/<owner>`, `file-revisions/<account>`).
 *   `integration-tools` is carried: it holds the command-line tools the person connected with their sign-ins, which the
 *   account's agents find through its launchers; left behind, every tool would have to be connected again.
 * `agent-homes` is not carried: it is one per harness, not per account, and account processes use the machine's where it
 * is (config-root.ts @@@agent-homes-shared).
 * A file is copied only where the account's home has none, and appears there whole (copied to `PARTIAL`, the carry's one
 * file of its own at the top of that home, then renamed), so a carry cut short runs again to the same end, and whatever
 * is in the account's home already stays. The marker written last says the carry is done; the machine's home is left as
 * it was (the window and other accounts still read it).
 * The account's process starts only once it is done: it opens the roster and the sign-ins as it starts. The window stays
 * responsive meanwhile (the copy is not on its thread), and it reports what it copied and how long that took.
 */
const MARKER = '.machine-home-carried'
const PARTIAL = '.machine-home-carrying'
const MACHINE = new Set([AGENT_HOMES_DIRNAME, 'agents', 'bin', 'acp-bridges', 'cache', 'capability-packages', 'devices', 'device-runtime-owner.json',
  'auth.json', 'engine-pids', 'desktop-user-data-path', 'agents.json', 'runtime-sessions', MARKER, PARTIAL,
  'file-store', 'file-cache', 'attachments', 'device-reads', 'project-files'])
const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PER_ACCOUNT = [path.join('private', 'password-vault', 'v1'), 'file-revisions']

type Roster = { agents: LocalAgentRecord[] } & Record<string, unknown>

function readRoster(file: string): Roster | null {
  if (!existsSync(file)) return null
  const roster = JSON.parse(readFileSync(file, 'utf8')) as Roster
  if (!Array.isArray(roster.agents)) throw new Error(`Invalid agent roster: ${file}`)
  return roster
}

function writeWhole(file: string, text: string): void {
  writeFileSync(`${file}.next`, text, { mode: 0o600 })
  renameSync(`${file}.next`, file)
}

const present = (file: string): Promise<boolean> => lstat(file).then(() => true, (error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') return false
  throw error
})

/**
 * Copies what is at `relative` in the machine's home into the account's, where that has none. Returns the bytes copied.
 * The window goes on writing there meanwhile (a file written whole has a temporary name first): what is gone by the time
 * it is read is no longer the machine's, and nothing is carried for it.
 */
async function carry(machineHome: string, accountHome: string, accountId: string, relative: string): Promise<number> {
  try {
    return await carryEntry(machineHome, accountHome, accountId, relative)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !await present(path.join(machineHome, relative))) return 0
    throw error
  }
}

async function carryEntry(machineHome: string, accountHome: string, accountId: string, relative: string): Promise<number> {
  const name = path.basename(relative)
  // Another account's folder (named by its id) stays; what is not named by an account (`v1/sync`) is carried.
  if (PER_ACCOUNT.includes(path.dirname(relative)) && ACCOUNT_ID.test(name) && name !== accountId) return 0
  const from = path.join(machineHome, relative), to = path.join(accountHome, relative)
  const entry = await lstat(from)
  if (entry.isDirectory()) {
    const made = !await present(to)
    if (made) await mkdir(to, { mode: 0o700 })
    let bytes = 0
    for (const child of await readdir(from)) bytes += await carry(machineHome, accountHome, accountId, path.join(relative, child))
    // Last: a read-only folder takes no children.
    if (made) await chmod(to, entry.mode & 0o777)
    return bytes
  }
  if (await present(to)) return 0
  if (entry.isSymbolicLink()) {
    const link = await readlink(from), inside = path.relative(machineHome, link)
    // An absolute link to something carried (an imported skill on Windows, skill-library/publish.ts) leads to the account's copy.
    const carried = path.isAbsolute(link) && !path.isAbsolute(inside) && !MACHINE.has(inside.split(path.sep)[0]) && !inside.startsWith('..')
    const target = carried ? path.join(accountHome, inside) : link
    // A folder's link is a junction on Windows: a normal account may make no other (EPERM).
    const file = await stat(from).then(found => found.isFile(), () => false)
    await symlink(target, to, file ? 'file' : directoryLinkType(target))
    return 0
  }
  // A socket or a pipe is its process's, not data.
  if (!entry.isFile()) return 0
  const partial = path.join(accountHome, PARTIAL)
  await rm(partial, { force: true })
  await cp(from, partial, { preserveTimestamps: true, mode: constants.COPYFILE_FICLONE })
  await rename(partial, to)
  return entry.size
}

export type HomeCarry = { agents: number, bytes: number, ms: number }

/** What it carried, or null when the account's home was carried before. */
export async function carryMachineHome(machineHome: string, accountHome: string, accountId: string): Promise<HomeCarry | null> {
  if (existsSync(path.join(accountHome, MARKER))) return null
  const started = Date.now()
  let agents = 0, bytes = 0
  mkdirSync(accountHome, { recursive: true, mode: 0o700 })
  if (existsSync(machineHome) && path.resolve(machineHome) !== path.resolve(accountHome)) {
    const machineRoster = readRoster(path.join(machineHome, 'agents.json'))
    if (machineRoster) {
      const lastOwner = readDeviceRuntimeOwner({ ...process.env, GUGU_HOME: machineHome })
      const ours = machineRoster.agents.filter(agent => (agentOwnerUserId(agent) || lastOwner) === accountId)
      const file = path.join(accountHome, 'agents.json')
      const own = readRoster(file) ?? { ...machineRoster, agents: [] }
      const kept = new Set(own.agents.map(agent => agent.gugu_user_id))
      const added = ours.filter(agent => !kept.has(agent.gugu_user_id))
      agents = added.length
      if (added.length || !existsSync(file)) writeWhole(file, JSON.stringify({ ...own, agents: [...own.agents, ...added] }, null, 2))
      for (const agent of ours) {
        const signIn = path.join('runtime-sessions', `${agent.gugu_user_id}.json`)
        if (!existsSync(path.join(machineHome, signIn))) continue
        mkdirSync(path.join(accountHome, 'runtime-sessions'), { recursive: true, mode: 0o700 })
        await carry(machineHome, accountHome, accountId, signIn)
      }
    }
    for (const name of await readdir(machineHome)) {
      if (!MACHINE.has(name)) bytes += await carry(machineHome, accountHome, accountId, name)
    }
  }
  writeFileSync(path.join(accountHome, MARKER), `${new Date().toISOString()}\n`)
  return { agents, bytes, ms: Date.now() - started }
}
