import { ConnectionError } from '@gugu/core/cloud/connections'
import { connectionBridge, connectionRoute } from '@/lib/connectionBridge'
import { refreshTag, refreshTagOn, ofMachine, replica, useReplica, type Reading } from '@/lib/replica'
import { libraryHostOf } from '@/session/renderer/features/library/library-host'
import type { ConnectionMetadataSnapshot, ConnectionMetadataStore } from '@/lib/connection-metadata'
import { connectionNeedsConfirmation } from './connection-application-status'
import { connectionReadDelay } from '@/lib/connection-read-policy'
import { CONNECTIONS_CHANGED } from './owner-connection-metadata'

/**
 * @@@connection-replicas — the connections library's data (@@@client-state-model). Signal tier: `CONNECTIONS_CHANGED` and
 * panel changes refresh them (the tag `CONNECTIONS`). Host-keyed ones are device scope (a host bound to an account carries its owner).
 */

/** Every connection model (a change anywhere: read them again where shown). */
export const CONNECTIONS = 'connections'
/** The host-keyed ones: `refreshTag(CONNECTIONS_ON_HOST, hostKey)` after that host's authorization changed. */
export const CONNECTIONS_ON_HOST = 'connections-on-host'

let watchers = 0
let unwatch = () => {}
/** While held: a connection change (made here, or heard from the owner's bus) reads every connection model again where
 * shown. The first holder reads them once: what changed while nobody listened. Returns the release. */
export function watchConnectionChanges(): () => void {
  if (watchers++ === 0) {
    void refreshTag(CONNECTIONS)
    unwatch = refreshTagOn(CONNECTIONS, (fire) => {
      window.addEventListener(CONNECTIONS_CHANGED, fire)
      return () => { window.removeEventListener(CONNECTIONS_CHANGED, fire) }
    })
  }
  return () => { if (--watchers === 0) unwatch() }
}

function ownerRoute(epoch: string) {
  const route = connectionBridge().routing.peek()
  if (route?.mode !== 'owner' || route.epoch !== epoch) throw new ConnectionError('route-changed', 'CONNECTION_ROUTE_CHANGED')
  return route
}

export const ownerConnections = replica({
  name: 'ownerConnections',
  tags: [CONNECTIONS],
  scope: 'account',
  read: (owner: string, epoch: string, deviceId: string | null): Promise<ConnectionMetadataSnapshot> =>
    connectionBridge().metadata(owner, deviceId, ownerRoute(epoch)).snapshot(),
  fresh: Infinity,
  toldBy: 'events',
  refreshEvery: (value) => (value?.application.some(connectionNeedsConfirmation) ? 3_000 : 15_000),
  // After 3 failed retries the reading is an error (said once, useConnectionReadNotice); the poll keeps asking.
  retry: 3,
  retryDelay: connectionReadDelay,
})

export function prefetchConnections(): void {
  void connectionRoute.fetch().then((route) => {
    if (route.mode === 'owner') void ownerConnections.prefetch(route.epoch, null)
  }, () => {})
}

export function useOwnerConnectionsReading(store: ConnectionMetadataStore | undefined): Reading<ConnectionMetadataSnapshot> {
  return useReplica(ownerConnections, store?.authorityEpoch ? [store.authorityEpoch, store.deviceId ?? null] : null)
}

export const integrationsCatalog = replica({
  name: 'integrationsCatalog',
  tags: [CONNECTIONS],
  scope: 'device',
  read: (_owner: string, hostKey: string, locale: string) => libraryHostOf(hostKey).integrations.list(locale),
  fresh: Infinity,
})

export const integrationStatuses = replica({
  name: 'integrationStatuses',
  tags: [CONNECTIONS, CONNECTIONS_ON_HOST],
  ...ofMachine,
  read: (_owner: string, hostKey: string) => libraryHostOf(hostKey).integrations.checkAllConnections(),
  fresh: 30_000,
})

export const configuredConnections = replica({
  name: 'configuredConnections',
  tags: [CONNECTIONS, CONNECTIONS_ON_HOST],
  ...ofMachine,
  read: (_owner: string, hostKey: string) => libraryHostOf(hostKey).integrations.checkConfiguredConnections(),
  fresh: Infinity,
})

export const integrationAccounts = replica({
  name: 'integrationAccounts',
  tags: [CONNECTIONS, CONNECTIONS_ON_HOST],
  ...ofMachine,
  read: (_owner: string, hostKey: string, integrationId: string) => libraryHostOf(hostKey).integrations.accounts(integrationId),
  fresh: 30_000,
})

export const integrationAccountChecks = replica({
  name: 'integrationAccountChecks',
  tags: [CONNECTIONS, CONNECTIONS_ON_HOST],
  ...ofMachine,
  read: (_owner: string, hostKey: string, integrationId: string) => libraryHostOf(hostKey).integrations.checkAccounts(integrationId),
  fresh: 30_000,
})

