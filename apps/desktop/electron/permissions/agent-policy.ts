import type { RuntimeAuthProvider } from '@gugu/core'
import type { AgentPolicy } from '../../edition-api/contract/main'

type Reader = () => Promise<AgentPolicy | undefined>
let read: Reader | undefined

/** Installed by the account host. A community host does not read identity or policy for launches. */
export function installAgentPolicy(provider: () => RuntimeAuthProvider | null, load: import('../../edition-api/contract/main').MainEdition['agentPolicy']) {
  read = load && (async () => {
    const auth = await provider()?.getAuth()
    return auth ? load(auth) : undefined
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
