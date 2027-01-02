import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { agentHomeSegments, AGENT_HOMES_DIRNAME } from '@gugu/session-core/agents/plugins'

/**
 * @@@claude-account-home - Each Gugu account signs in to Claude in its own `CLAUDE_CONFIG_DIR`, and Claude keeps the
 * sign-in there. The machine's root (agent-homes/claude) stays the root of the account whose sign-in it holds
 * (`live-account.json`): nothing is moved, that account does not sign in again. The first account to start takes it only
 * while nothing was ever put in it; an older root whose owner nobody recorded is nobody's and stays as it is. Every other
 * account gets a root in its own home (`GUGU_CLAUDE_HOME`, read by `resolveAgentHome`) whose `projects` is the machine's,
 * so the conversations it already had continue. Where that cannot be set up the account still starts, and Claude alone
 * reports why (`GUGU_CLAUDE_HOME_ERROR`): ❌ never run it in the shared root instead.
 */
export function giveOwnClaudeHome(env: NodeJS.ProcessEnv, accountId: string, platform: NodeJS.Platform = process.platform): void {
  const machine = env.GUGU_MACHINE_HOME, own = env.GUGU_HOME
  if (!machine || !own || path.resolve(machine) === path.resolve(own)) return
  const shared = path.join(machine, AGENT_HOMES_DIRNAME, 'claude')
  try {
    if (claudeRootOwner(shared, accountId) === accountId) return
    env.GUGU_CLAUDE_HOME = own
    const segments = agentHomeSegments('claude', '.claude')
    const history = path.join(machine, ...segments, 'projects'), root = path.join(own, ...segments), link = path.join(root, 'projects')
    mkdirSync(history, { recursive: true, mode: 0o700 })
    mkdirSync(root, { recursive: true, mode: 0o700 })
    // A junction needs no privilege on Windows.
    if (!lstatSync(link, { throwIfNoEntry: false })) symlinkSync(history, link, platform === 'win32' ? 'junction' : 'dir')
  } catch (error) {
    env.GUGU_CLAUDE_HOME = own
    env.GUGU_CLAUDE_HOME_ERROR = `Claude's folder for this Gugu account could not be set up: ${error instanceof Error ? error.message : String(error)}`
  }
}

/**
 * Whose the machine's root is; '' where it is nobody's. `lastAccount` is what a computer kept before it recorded an
 * owner (desktop-startup-maintenance.ts), empty when nobody was signed in then.
 */
function claudeRootOwner(shared: string, accountId: string): string {
  const file = path.join(shared, 'live-account.json')
  if (!existsSync(file)) {
    if (existsSync(shared) && readdirSync(shared).some(name => name !== path.basename(file))) return ''
    claimRecord(shared, file, accountId)
  }
  const kept = readRecord(file)
  return kept.account || kept.lastAccount || ''
}

/**
 * Account processes start side by side, so the record is made only where there is none, and whole: written beside the
 * root, which stays untouched until then, and linked into place. Whoever comes second reads what the first one wrote.
 */
function claimRecord(shared: string, file: string, accountId: string): void {
  mkdirSync(shared, { recursive: true, mode: 0o700 })
  const candidate = `${shared}.${accountId}.claim`
  writeFileSync(candidate, JSON.stringify({ account: accountId }), { mode: 0o600 })
  try {
    linkSync(candidate, file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  } finally {
    unlinkSync(candidate)
  }
}

function readRecord(file: string): { account?: string, lastAccount?: string } {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as { account?: string, lastAccount?: string }
  } catch (error) {
    throw new Error(`the sign-in record ${file} cannot be read (delete it and restart Gugu)`, { cause: error })
  }
}
