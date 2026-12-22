import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { agentOwnerUserId, readDeviceRuntimeOwner, type LocalAgentRecord } from '@gugu/core'

/**
 * @@@account-home-carry - An account's process keeps its agents, their sign-ins and its private data in its own home
 * (`accounts/<id>/home`, server-layout.ts applyAccountEnv). A computer that ran its accounts in the window kept them in
 * the machine's home (GUGU_HOME), which no account process reads: without this, every agent made before is missing
 * from the account's roster and its sessions do not open.
 * Before an account's process first starts, the window carries over what of the machine's home is the account's:
 * - the roster rows it owns (or, unrecorded, the rows of the account the machine last ran for), with the sign-in
 *   (`runtime-sessions/<agent>.json`) of each;
 * - everything else, but what belongs to the machine (launchers, bridges, packages, devices), the caches, which can run to
 *   gigabytes and are fetched again on demand (`file-store`, `attachments`, `device-reads`, `project-files`; the account
 *   closure counts the last three as caches too, desktop-account-closure.ts), and another account's own folder
 *   (`private/password-vault/v1/<owner>`, `file-revisions/<account>`).
 *   `integration-tools` is carried: it holds the command-line tools the person connected with their sign-ins, which the
 *   account's agents find through its launchers; left behind, every tool would have to be connected again.
 * A file is copied only where the account's home has none, so a carry cut short runs again to the same end, and
 * whatever the account's process wrote already stays. The marker written last says the carry is done; the machine's
 * home is left as it was (the window and other accounts still read it).
 * It runs on the window's main thread before the account's process starts, so it reports what it copied and how long
 * that took.
 */
const MARKER = '.machine-home-carried'
const MACHINE = new Set(['agents', 'bin', 'acp-bridges', 'cache', 'capability-packages', 'devices', 'device-runtime-owner.json',
  'auth.json', 'engine-pids', 'desktop-user-data-path', 'agents.json', 'runtime-sessions', MARKER,
  'file-store', 'attachments', 'device-reads', 'project-files'])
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

export type HomeCarry = { agents: number, bytes: number, ms: number }

/** What it carried, or null when the account's home was carried before. */
export function carryMachineHome(machineHome: string, accountHome: string, accountId: string): HomeCarry | null {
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
        cpSync(path.join(machineHome, signIn), path.join(accountHome, signIn), { force: false, preserveTimestamps: true })
      }
    }
    for (const name of readdirSync(machineHome)) {
      if (MACHINE.has(name)) continue
      cpSync(path.join(machineHome, name), path.join(accountHome, name), {
        recursive: true, force: false, errorOnExist: false, preserveTimestamps: true, verbatimSymlinks: true,
        // Another account's folder (named by its id) stays; what is not named by an account (`v1/sync`) is carried.
        filter: (source) => {
          const relative = path.relative(machineHome, source), name = path.basename(relative)
          if (PER_ACCOUNT.includes(path.dirname(relative)) && ACCOUNT_ID.test(name) && name !== accountId) return false
          const entry = lstatSync(source)
          if (entry.isFile()) bytes += entry.size
          return true
        },
      })
    }
  }
  writeFileSync(path.join(accountHome, MARKER), `${new Date().toISOString()}\n`)
  return { agents, bytes, ms: Date.now() - started }
}
