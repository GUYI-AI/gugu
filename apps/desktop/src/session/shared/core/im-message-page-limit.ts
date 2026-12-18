export function requireMessagePageLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error('Invalid persistent message page limit')
}
