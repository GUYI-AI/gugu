/**
 * The desktop window runs each signed-in account's sessions in that account's own process (electron/account-process)
 * when GUGU_ACCOUNT_PROCESS_MODE=1: by default in Beta and dev builds, not yet in production
 * (desktop-startup-environment.ts). A server runs its accounts its own way.
 */
export function accountProcessModeOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GUGU_ACCOUNT_PROCESS_MODE === '1' && env.GUGU_SERVER_MODE !== '1'
}

/**
 * The window's IPC for the signed-in account's process as a machine: `invoke` reads it, the event pushes
 * each change. `AccountProcessHome | null`; the renderer reaches that device over the local link.
 */
export const ACCOUNT_PROCESS_HOME_CHANNEL = 'account-process:home'
/** Each signed-in account's unread badge as its process counts it: asked (invoke) and pushed on each change (send). */
export const ACCOUNT_UNREAD_CHANNEL = 'account-process:unread'

/**
 * The window's account's process as a machine: its device is the machine reached over the local link. `deviceId` is null
 * while that process comes up, and `down` once it will not serve (its start failed, or no device in time). Null while the
 * window knows of no account: signed out, or the page has not told it yet. Whether anyone is signed in is the page's to
 * say (renderer-is-auth-server); the window says only whether that account's process serves. `moving`: its data is being
 * brought into its folder first, for longer than a moment.
 */
export type AccountProcessHome = { accountId: string; deviceId: string | null; down: boolean; moving?: true }

/** What a signed-in account is, as its page said while it showed it: the switcher's row for it. Not a secret. */
export type PageSpace = { kind: 'personal' | 'organization'; name: string | null }
/** An account signed in on this computer (account-process/page-sign-ins.ts list): null `space` until its page has said. */
export type ListedPageSignIn = { accountId: string; email: string | null; space: PageSpace | null }
