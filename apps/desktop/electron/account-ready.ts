/**
 * @@@account-ready - When an account process is serving: its attach socket is open (sessionpage-boot-continuation.ts),
 * after any sign-in grant was redeemed and the session host booted. The desktop's account process reports it to the
 * window (server-entry.ts), and takes a sign-out on its control channel only from then on: a sign-out while the grant is
 * still being redeemed would be undone by the redemption writing the session back.
 */
/** `deviceId`: this account's device on this computer, null when it could not be resolved. */
export type AccountReadiness = { ready: true; socket: string; deviceId: string | null } | { ready: false; error: string }

let settle: ((readiness: AccountReadiness) => void) | null = null
const settled = new Promise<AccountReadiness>((resolve) => { settle = resolve })

export function markAccountServing(readiness: AccountReadiness): void {
  if (!settle) throw new Error('The account process already reported whether it is serving')
  settle(readiness)
  settle = null
}

export function accountServing(): Promise<AccountReadiness> {
  return settled
}
