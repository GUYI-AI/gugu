import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { agentHomeSegments, AGENT_HOMES_DIRNAME } from '@gugu/session-core/agents/plugins'

/**
 * @@@claude-account-home - Each Gugu account signs in to Claude in its own `CLAUDE_CONFIG_DIR`, and Claude keeps the
 * sign-in there. The machine's root (agent-homes/claude) stays the root of the account whose sign-in it holds
 * (`live-account.json`; the first to start when none is recorded): nothing is moved, nobody signs in again. Another
 * account gets a root in its own home (`GUGU_CLAUDE_HOME`, read by `resolveAgentHome`) whose `projects` is the machine's,
 * so the conversations it already had continue.
 */
export function giveOwnClaudeHome(env: NodeJS.ProcessEnv, accountId: string, platform: NodeJS.Platform = process.platform): void {
  const machine = env.GUGU_MACHINE_HOME, own = env.GUGU_HOME
  if (!machine || !own || path.resolve(machine) === path.resolve(own)) return
  const shared = path.join(machine, AGENT_HOMES_DIRNAME, 'claude')
  if (claudeRootOwner(shared, accountId) === accountId) return
  env.GUGU_CLAUDE_HOME = own
  const segments = agentHomeSegments('claude', '.claude')
  const history = path.join(machine, ...segments, 'projects'), root = path.join(own, ...segments), link = path.join(root, 'projects')
  mkdirSync(history, { recursive: true, mode: 0o700 })
  mkdirSync(root, { recursive: true, mode: 0o700 })
  // A junction needs no privilege on Windows.
  if (!lstatSync(link, { throwIfNoEntry: false })) symlinkSync(history, link, platform === 'win32' ? 'junction' : 'dir')
}

/** `lastAccount` is what a computer kept before it recorded an owner (desktop-startup-maintenance.ts). */
function claudeRootOwner(shared: string, accountId: string): string {
  const file = path.join(shared, 'live-account.json')
  const kept = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as { account?: string, lastAccount?: string } : null
  const owner = kept?.account || kept?.lastAccount
  if (owner) return owner
  mkdirSync(shared, { recursive: true, mode: 0o700 })
  writeFileSync(file, JSON.stringify({ account: accountId }), { mode: 0o600 })
  return accountId
}
