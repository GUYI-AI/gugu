import type { AgentHomeScan } from '@gugu/session-core/workspace-server/agent-config'
import { getAgentConfigRuntimeClient } from '@renderer/lib/agent-config/runtime-client'
import { compareVersions } from '@renderer/features/settings/agents-page/agent-account'
import { firstInstallImportHomes } from '@renderer/features/settings/subscriptions/first-install-import-notice'
import { errorText } from '@renderer/features/settings/subscriptions/subscription-queries'
import { agentInstallationStatus } from '@renderer/lib/stores/agent-replicas'
import { useReplica, type Reading } from '@/lib/replica'
import { localCopyOf } from './local-copy'

/** Whether an agent found on this computer starts out ticked. */
export const BRING_BY_DEFAULT = true

/** Below it Claude Code cannot use the terminal's sign-in from Gugu's own configuration root, so the row says to sign in again. */
const CLAUDE_TERMINAL_SIGN_IN_FROM = '2.1.144'

// Hooks run commands, so they are only ever taken in from Settings, where each is asked for.
const GROUPS = ['rules', 'skills', 'mcp', 'agents', 'models', 'settings'] as const

export type BringRow = {
  id: string
  name: string
  groups: (typeof GROUPS)[number][]
  /** `terminal`: used as it is. `relogin`: there is one, but this computer's copy is too old to use it. */
  signIn: 'terminal' | 'relogin' | 'none'
  version?: string
}

function bringRow(home: AgentHomeScan, claude: ReturnType<typeof localCopyOf>): BringRow {
  const old = home.providerId === 'claude' && claude.kind === 'usable' && compareVersions(claude.version, CLAUDE_TERMINAL_SIGN_IN_FROM) < 0
  return {
    id: home.providerId, name: home.name,
    groups: GROUPS.filter((id) => home.groups.some((group) => group.id === id && group.count > 0)),
    signIn: !home.signedIn ? 'none' : old ? 'relogin' : 'terminal',
    ...(old ? { version: claude.version } : {}),
  }
}

/** The agents set up on this computer before Gugu: no rows until both what they have and which copy runs are known. */
export function useBringRows(): { homes: Reading<AgentHomeScan[]>; rows: BringRow[] } {
  const homes = useReplica(firstInstallImportHomes, [null])
  const statuses = useReplica(agentInstallationStatus, [null])
  if (homes.state !== 'value' || statuses.state !== 'value') return { homes, rows: [] }
  const claude = localCopyOf(statuses.value.find((status) => status.id === 'claude'))
  return { homes, rows: homes.value.map((home) => bringRow(home, claude)).filter((row) => row.groups.length > 0 || row.signIn !== 'none') }
}

/** An agent left unticked is recorded too: it starts fresh, with its own sign-in. */
export async function bringAgent(row: BringRow, ticked: boolean): Promise<void> {
  const signInSource = !ticked || row.signIn === 'relogin' ? 'gugu' : row.signIn === 'terminal' ? 'terminal' : undefined
  const result = await (await getAgentConfigRuntimeClient()).importAgentHome({
    providerId: row.id, groups: ticked ? row.groups : [], ...(ticked ? {} : { skip: true }), ...(signInSource ? { signInSource } : {}),
  })
  if (!result.success) throw new Error(errorText(result.error))
}
