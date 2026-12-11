import type { AgentHomeScan } from '@gugu/session-core/workspace-server/agent-config'
import { getAgentConfigRuntimeClient } from '@renderer/lib/agent-config/runtime-client'
import { firstInstallImportHomes } from '@renderer/features/settings/subscriptions/first-install-import-notice'
import { errorText } from '@renderer/features/settings/subscriptions/subscription-queries'
import { useReplica, type Reading } from '@/lib/replica'

/** Whether an agent found on this computer starts out ticked. */
export const BRING_BY_DEFAULT = true

// Hooks run commands, so they are only ever taken in from Settings, where each is asked for.
const GROUPS = ['rules', 'skills', 'mcp', 'agents', 'models', 'settings'] as const

export type BringRow = {
  id: string
  name: string
  groups: (typeof GROUPS)[number][]
  /** The terminal holds a sign-in that is used as it is. */
  signedIn: boolean
}

function bringRow(home: AgentHomeScan): BringRow {
  return {
    id: home.providerId, name: home.name,
    groups: GROUPS.filter((id) => home.groups.some((group) => group.id === id && group.count > 0)),
    signedIn: home.signedIn === true,
  }
}

/** The agents set up on this computer before Gugu. */
export function useBringRows(): { homes: Reading<AgentHomeScan[]>; rows: BringRow[] } {
  const homes = useReplica(firstInstallImportHomes, [null])
  if (homes.state !== 'value') return { homes, rows: [] }
  return { homes, rows: homes.value.map(bringRow).filter((row) => row.groups.length > 0 || row.signedIn) }
}

/** An agent left unticked is recorded too: it starts fresh, with its own sign-in. */
export async function bringAgent(row: BringRow, ticked: boolean): Promise<void> {
  const signInSource = !ticked ? 'gugu' : row.signedIn ? 'terminal' : undefined
  const result = await (await getAgentConfigRuntimeClient()).importAgentHome({
    providerId: row.id, groups: ticked ? row.groups : [], ...(ticked ? {} : { skip: true }), ...(signInSource ? { signInSource } : {}),
  })
  if (!result.success) throw new Error(errorText(result.error))
}
