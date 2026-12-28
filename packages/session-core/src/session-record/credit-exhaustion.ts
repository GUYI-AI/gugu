/** A gateway refusal that names its own reason is about someone's allowance, not the person's credits running out. */
function namesReason(value: unknown): boolean {
  if (typeof value === 'string') {
    const start = value.indexOf('{'), end = value.lastIndexOf('}');
    if (start < 0 || end <= start) return false;
    try { return namesReason(JSON.parse(value.slice(start, end + 1))); } catch { return false; }
  }
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  const error = row.error && typeof row.error === 'object' ? row.error as Record<string, unknown> : row;
  return error.code === 'credits_exhausted' && typeof error.reason_code === 'string';
}

/** Only the gateway's own refusal is evidence that credits interrupted this turn: it picks the Top up action, never the words. */
export function isCreditExhaustion(outcome: import('../acp/models/turns/turn').TranscriptTurnOutcome): boolean {
  if (outcome.kind !== 'error' || outcome.signInRequired || namesReason(outcome.detail)) return false;
  if (outcome.creditsExhausted) return true;
  const text = outcome.said ?? '';
  if (/^咕咕积分用完了[。！]/.test(text)) return true;
  const detail = outcome.detail ?? '';
  return /["']code["']\s*:\s*["']credits_exhausted["']/.test(detail)
    && /咕咕积分|Gugu credits/i.test(detail);
}
