import { HarnessStartupError } from '@gugu/session-core/agents/plugins'
import type { AgentPolicy, EditionAgentPolicy } from '../contract/main'

let rules: EditionAgentPolicy | undefined

/** Installed by the account host. A community host holds no rules for launches. */
export function installAgentPolicy(held: EditionAgentPolicy | undefined) { rules = held }
/** What this computer holds: no sign-in is read and nothing is asked. */
export async function currentAgentPolicy(): Promise<AgentPolicy | undefined> {
  try { return rules?.current() }
  catch (cause) { throw new HarnessStartupError(cause instanceof Error ? cause.message : String(cause), { cause }) }
}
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
