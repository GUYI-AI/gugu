/**
 * True in the desktop window, which runs the signed-in account's sessions in that account's own process
 * (electron/account-process) and hosts none itself: GUGU_ACCOUNT_PROCESS_MODE=1, set at its start
 * (desktop-startup-environment.ts). False in an account's process and every other host of sessions.
 */
export function accountProcessModeOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GUGU_ACCOUNT_PROCESS_MODE === '1' && env.GUGU_SERVER_MODE !== '1'
}

/**
 * The window's IPC for the signed-in account's process as a machine: `invoke` reads it, the event pushes
 * each change. `AccountProcessHome | null`; the renderer reaches that device over the local link.
 */
export const ACCOUNT_PROCESS_HOME_CHANNEL = 'account-process:home'

/**
 * The window's account's process as a machine: its device is the machine reached over the local link. `deviceId` is null
 * while that process comes up, and `down` once it will not serve (its start failed, or no device in time). Null while the
 * window knows of no account: signed out, or the page has not told it yet. Whether anyone is signed in is the page's to
 * say (renderer-is-auth-server); the window says only whether that account's process serves. `moving`: its data is being
 * brought into its folder first, for longer than a moment.
 */
export type AccountProcessHome = { accountId: string; deviceId: string | null; down: boolean; moving?: true }

/** What a signed-in account is, as its page said while it showed it: the switcher's row for it. Not a secret. */
export type PageSpace = {
  /** A personal account's public picture, or an organization's small local marks. No sign-in or file access is needed. */
  avatarUrl?: string
  logo?: string
  logoDark?: string
  kind: 'personal' | 'organization'; name: string | null; reach?: ReachableSpace[]
  /** The address the person knows the account by, where it signs in under another (an organization's account). */
  address?: string
}
/**
 * A space an account can enter though this device holds no sign-in for it: the account it signs in as, its name, and the
 * edition's own word for it (edition.me.enterSpace).
 */
export type ReachableSpace = { accountId: string; name: string; key: string }
/**
 * An account kept on this device (account-process/page-sign-ins.ts list): null `space` until its page has said;
 * `signedOut` once the server ended its sign-in, until it is signed in again; `disabled` once signing it in again was
 * answered that the account is disabled.
 */
export type ListedPageSignIn = {
  accountId: string; email: string | null; space: PageSpace | null; signedOut: boolean; disabled?: true
  /** The self-hosted server the account is on (its address); absent = the official one. */
  server?: string
}
