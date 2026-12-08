import { AgentAppDetailDialog } from '@renderer/features/apps/agent-app-detail-dialog';

export function AgentDetailModal({ agentId, onClose }: { agentId: string | null; onClose: () => void }) {
  return agentId === null ? null : <AgentAppDetailDialog key={agentId} agentId={agentId} onClose={onClose} />;
}
