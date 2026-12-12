import type { AgentInstallationStatus } from '@shared/core/agents/agent-payload';

type Source = Pick<AgentInstallationStatus, 'id' | 'used' | 'reading'>;

// Only automatic Codex may switch to a managed copy at creation. A catalog read never installs it.
export function canPrepareCodex(agent: Source | undefined): boolean {
  return agent?.id === 'codex' && agent.used?.kind === 'auto';
}

export function canRepairCodex(agent: Source): boolean {
  return canPrepareCodex(agent) && agent.reading === 'detected-but-broken';
}
