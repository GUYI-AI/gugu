import { isAssistantPanelReadRetryable, withAssistantPanelReadDeadline } from '@gugu/core/cloud/assistantPanelRead'
import { replica, useReplica, type Reading } from '@/lib/replica'
import { assistantPanelBodies } from '@/lib/assistantPanelBodies'
import type { IntegrationMetadata } from '@/session/renderer/features/integrations/integrations-provider'
import { connectionMetadataKey, type ConnectionMetadataStore } from '../connections/connection-metadata'
import { CONNECTIONS_CHANGED, peekOwnerConnectionMetadata, readOwnerConnectionMetadata } from '../connections/owner-connection-metadata'
import { peekAssistantPanelIntegration, peekAssistantPanelIntegrations, readAssistantPanelIntegration, readAssistantPanelIntegrations } from './assistant-panel-integrations'
import { onAssistantPanelChanged } from './assistant-panel-replica'

// Live objects (stores) the key-only replicas below find by key; an unregistered key is a failed read (❌ a hang).
const stores = new Map<string, ConnectionMetadataStore>()

export function registerConnectionStore(store: ConnectionMetadataStore): string {
  const key = connectionMetadataKey(store)
  stores.set(key, store)
  return key
}

function storeOf(key: string): ConnectionMetadataStore {
  const store = stores.get(key)
  if (!store) throw new Error(`The store of this connection is not registered (${key})`)
  return store
}

type ConnectionList = Awaited<ReturnType<typeof readAssistantPanelIntegrations>>

/**
 * The applications a connection store lists: the one reading of an assistant panel's list (the phone, the App counts and
 * the desktop's IntegrationsProvider). Signal tier: its panel's changes and `CONNECTIONS_CHANGED` (`watch`).
 */
export const connectionList = replica({
  name: 'connectionList',
  scope: 'account',
  read: async (_owner: string, storeKey: string, owned: boolean, locale: string): Promise<ConnectionList> => {
    const store = storeOf(storeKey)
    return withAssistantPanelReadDeadline(() => (owned ? readOwnerConnectionMetadata(store, locale) : readAssistantPanelIntegrations(store, locale)))
  },
  local: (_owner: string, storeKey: string, owned: boolean, locale: string) => {
    const store = stores.get(storeKey)
    if (!store) return undefined
    return (owned ? peekOwnerConnectionMetadata(store, locale) : peekAssistantPanelIntegrations(store, locale)) ?? undefined
  },
  retry: 2,
  refreshOnFocus: true,
  // A panel whose computer is still waking (a retryable failure): asked again while shown, as no push says it woke.
  refreshEvery: (_value, error, _storeKey, owned) => (!owned && error && isAssistantPanelReadRetryable(error) ? 30_000 : false),
  watch: {
    group: (storeKey) => storeKey,
    start: (_owner, storeKey) => {
      const store = storeOf(storeKey)
      const refresh = () => { void connectionList.refresh(storeKey) }
      const stopPanel = store.assistantId ? onAssistantPanelChanged(store.assistantId, refresh) : () => undefined
      window.addEventListener(CONNECTIONS_CHANGED, refresh)
      return () => { stopPanel(); window.removeEventListener(CONNECTIONS_CHANGED, refresh) }
    },
  },
})

export function useConnectionList(store: ConnectionMetadataStore | undefined, owned: boolean, locale: string, enabled = true): Reading<ConnectionList> {
  const key = store ? registerConnectionStore(store) : null
  return useReplica(connectionList, key && enabled ? [key, owned, locale] : null)
}

/** One application's full catalog entry, content-addressed by `catalogVersion` (read once). */
export const assistantIntegrationDetail = replica({
  name: 'assistantIntegrationDetail',
  scope: 'account',
  read: async (_owner: string, storeKey: string, id: string, _catalogVersion: string | null, locale: string): Promise<IntegrationMetadata> => {
    const store = storeOf(storeKey)
    await assistantPanelBodies.ready
    return withAssistantPanelReadDeadline(() => readAssistantPanelIntegration(store, id, locale))
  },
  local: (_owner: string, storeKey: string, id: string, _catalogVersion: string | null, locale: string) =>
    peekAssistantPanelIntegration(stores.get(storeKey), id, locale),
  fresh: Infinity,
  // Not retried by itself: a store nobody registered is a failure said at once, and the page offers a retry.
})

export function useAssistantIntegrationDetail(store: ConnectionMetadataStore | undefined, summary: IntegrationMetadata | null | undefined, locale: string) {
  const key = store ? registerConnectionStore(store) : null
  const reading = useReplica(assistantIntegrationDetail, key && summary?.metadataOnly ? [key, summary.id, summary.catalogVersion ?? null, locale] : null)
  return { summaryIsFull: !summary?.metadataOnly, reading }
}
