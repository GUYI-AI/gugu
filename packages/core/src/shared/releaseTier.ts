/** A build people install for real, as opposed to beta, dev and acceptance builds: the domestic app or the global one. */
export function isReleaseTier(tier: string | undefined): boolean {
  return tier === 'production' || tier === 'global'
}
