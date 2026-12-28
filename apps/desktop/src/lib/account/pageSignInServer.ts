import { ownServer } from '@gugu/core/cloud/ownServer'

/**
 * @@@kept-server - the accounts kept on this device may be on different servers, and a kept sign-in is only ever used
 * with its own. Whether this row's is another one than the app runs against now.
 */
export const onAnotherServer = (row: { server?: string }): boolean => (row.server ?? null) !== (ownServer()?.url ?? null)
