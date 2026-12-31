import type { RuntimeAuthProvider } from '@gugu/core'
import { HarnessStartupError } from '@gugu/session-core/agents/plugins'
import type { AgentPolicy } from '../contract/main'

type Reader = () => Promise<AgentPolicy | undefined>
let read: Reader | undefined

/** Installed by the account host. A community host does not read identity or policy for launches. */
export function installAgentPolicy(provider: () => RuntimeAuthProvider | null, load: import('../contract/main').MainEdition['agentPolicy']) {
  read = load && (async () => {
    // A sign-in that is being renewed or cannot be reached is not a reason to refuse: the edition says what holds then.
    const auth = await provider()?.getAuth().catch(() => null)
    try { return await load(auth?.accessToken && auth.userId ? auth : null) }
    catch (cause) { throw new HarnessStartupError(cause instanceof Error ? cause.message : String(cause), { cause }) }
  })
}
export const currentAgentPolicy = () => read?.()
export async function requiresIsolation() {
  const rule = await currentAgentPolicy()
  return !!(rule?.sandbox || rule?.deniedPrograms.length || rule?.deniedFolders?.length)
}
export async function allowedIntegrations<T extends { integrationId: string }>(entries: readonly T[], owner: string) {
  const policy = await currentAgentPolicy()
  if (!policy) return entries
  if (policy.accountId !== owner) throw new Error('The signed-in account changed.')
  const allow = policy.integrations
  return allow ? entries.filter(entry => allow.includes(entry.integrationId)) : entries
}
