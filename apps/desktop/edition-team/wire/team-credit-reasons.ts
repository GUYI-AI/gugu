export type TeamCreditStopReason = 'team_member_monthly_cap_reached' | 'team_credits_exhausted'

export function teamCreditStopReason(value: unknown): TeamCreditStopReason | null {
  return value === 'team_member_monthly_cap_reached' || value === 'team_credits_exhausted' ? value : null
}
