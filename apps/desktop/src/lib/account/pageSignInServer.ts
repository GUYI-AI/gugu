import { ownServer } from '@gugu/core/cloud/ownServer'
import type { OwnServerHost } from '../../../shared/own-server'

export const ownServerHost = (): OwnServerHost | undefined =>
  (globalThis as { guguOwnServerHost?: OwnServerHost }).guguOwnServerHost

/**
 * @@@kept-server - the accounts kept on this device may be on different servers, and a kept sign-in is only ever used
 * with its own. Whether this row's is another one than the app runs against now. Only a host that keeps them apart by
 * server (keepsSignIns) says where a row is; elsewhere every row counts as here.
 */
export const onAnotherServer = (row: { server?: string }): boolean =>
  !!ownServerHost()?.keepsSignIns && (row.server ?? null) !== (ownServer()?.url ?? null)
