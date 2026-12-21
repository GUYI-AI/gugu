export type TeamCreditStopReason = 'team_member_monthly_cap_reached' | 'team_credits_exhausted';

export function teamCreditStopReason(value: unknown): TeamCreditStopReason | null {
  return value === 'team_member_monthly_cap_reached' || value === 'team_credits_exhausted' ? value : null;
}

/** Only typed gateway/control-plane fields select team copy. Never match a message or a balance. */
export function teamCreditReason(value: unknown): TeamCreditStopReason | null {
  if (typeof value === 'string') {
    const start = value.indexOf('{'), end = value.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try { return teamCreditReason(JSON.parse(value.slice(start, end + 1))); } catch { return null; }
  }
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const error = row.error && typeof row.error === 'object' ? row.error as Record<string, unknown> : row;
  return error.code === 'credits_exhausted' ? teamCreditStopReason(error.reason_code) : null;
}

/** Only the gateway's own refusal is evidence that credits interrupted this turn: it picks the Top up action, never the words. */
export function isCreditExhaustion(outcome: import('../acp/models/turns/turn').TranscriptTurnOutcome): boolean {
  if (outcome.kind !== 'error' || outcome.signInRequired || teamCreditReason(outcome.detail)) return false;
  const text = outcome.said ?? '';
  if (/^咕咕积分用完了[。！]/.test(text)) return true;
  const detail = outcome.detail ?? '';
  return /["']code["']\s*:\s*["']credits_exhausted["']/.test(detail)
    && /咕咕积分|Gugu credits/i.test(detail);
}
