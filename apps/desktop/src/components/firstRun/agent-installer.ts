import type { AgentProviderId } from '@gugu/session-plugins/agents'

type Install = (ids: readonly AgentProviderId[]) => Promise<void>

let host: Install | null = null

/** The mounted AgentInstallHost. A module value, not a context: the product is another React root (embedded.tsx). */
export function setAgentInstaller(install: Install | null): void {
  host = install
}

/** Put these agents on this computer's install record; the host installs them in the background. */
export const installAgents: Install = async (ids) => {
  if (!host) throw new Error('AgentInstallHost is missing')
  return host(ids)
}
