/**
 * The desktop window runs each signed-in account's sessions in that account's own process (electron/account-process),
 * behind GUGU_ACCOUNT_PROCESS_MODE=1 while that is being built. A server runs its accounts its own way.
 */
export function accountProcessModeOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GUGU_ACCOUNT_PROCESS_MODE === '1' && env.GUGU_SERVER_MODE !== '1'
}
