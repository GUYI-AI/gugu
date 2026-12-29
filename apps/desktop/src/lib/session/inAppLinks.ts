import { platform } from '../../platform'

export const SERVER_LOGIN_APPROVE_EVENT = 'gugu:server-login-approve'
export type ServerLoginApproveDetail = { code: string }

/** Only a shell with an approval host should claim a server sign-in link. */
export function handlesServerLogin(mobile: boolean) {
  return mobile || platform.kind === 'electron'
}
