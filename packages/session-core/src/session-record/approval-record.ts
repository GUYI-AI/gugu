import type { ApprovalRecord, Settlement } from './contract';
import { isPlanApprovalToolName } from './sources/question-tools';

/**
 * The record line for a settled tool approval; null while pending, for questions, host asks, and plan
 * approvals (those keep their full receipt). The only place that decides which settlements get a line.
 */
export function toApprovalRecord(settlement: Settlement): ApprovalRecord | null {
  if (settlement.kind !== 'permission' || settlement.origin || settlement.state === 'pending') return null;
  const tool = settlement.tool ?? settlement.title ?? '';
  if (isPlanApprovalToolName(tool)) return null;
  const at = settlement.resolvedAt ?? 0;
  const base = {
    requestId: settlement.itemId,
    tool,
    ...(settlement.detail ? { detail: settlement.detail } : {}),
    at,
  };
  if (settlement.state === 'cancelled' || settlement.optionId === null) return { ...base, outcome: 'cancelled' };
  const option = settlement.options?.find((candidate) => candidate.optionId === settlement.optionId);
  const outcome = option?.kind === 'allow_once' ? 'allowed'
    : option?.kind === 'allow_always' ? 'allowed-session'
    : option?.kind === 'reject_once' || option?.kind === 'reject_always' ? 'denied'
    : 'answered';
  return {
    ...base,
    outcome,
    ...(outcome === 'answered' && option ? { answer: option.name } : {}),
    ...(settlement.resolvedBy ? { answeredBy: settlement.resolvedBy } : {}),
    ...(settlement.note ? { note: settlement.note } : {}),
  };
}
