/**
 * The desktop window runs each signed-in account's sessions in that account's own process (electron/account-process),
 * behind GUGU_ACCOUNT_PROCESS_MODE=1 while that is being built. A server runs its accounts its own way.
 */
export function accountProcessModeOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GUGU_ACCOUNT_PROCESS_MODE === '1' && env.GUGU_SERVER_MODE !== '1'
}

/**
 * The window's IPC for the signed-in account's process as a machine: `invoke` reads it, the event pushes
 * each change. `{ accountId, deviceId } | null`; the renderer reaches that device over the local link, and waits for it
 * while `deviceId` is still null.
 */
export const ACCOUNT_PROCESS_HOME_CHANNEL = 'account-process:home'

/**
 * The signed-in account's process as a machine: its device is the machine reached over the local link. `deviceId` is null
 * while that process comes up (requests wait for it); the whole value is null when signed out or when its start failed.
 */
export type AccountProcessHome = { accountId: string; deviceId: string | null }
