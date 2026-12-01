import type { IntegrationMetadata } from '@/session/renderer/features/integrations/integrations-provider'
import { replica } from '@/lib/replica'
import { withConnectionReadDeadline } from '@gugu/core/cloud/connectionRead'
import { connectionMetadataKey, type ConnectionMetadataStore } from '@/lib/connection-metadata'
import { peekConnectionIntegration, readConnectionIntegration } from './connection-integrations'

// Live stores the key-only replicas below find by key; an unregistered key is a failed read (❌ a hang).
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

/** One application's full catalog entry, content-addressed by `catalogVersion` (read once). */
export const connectionIntegrationDetail = replica({
  name: 'connectionIntegrationDetail',
  scope: 'account',
  read: async (_owner: string, storeKey: string, id: string, _catalogVersion: string | null, locale: string): Promise<IntegrationMetadata> =>
    withConnectionReadDeadline(() => readConnectionIntegration(storeOf(storeKey), id, locale)),
  local: (_owner: string, storeKey: string, id: string, _catalogVersion: string | null, locale: string) =>
    peekConnectionIntegration(stores.get(storeKey), id, locale),
  fresh: Infinity,
  // Not retried by itself: a store nobody registered is a failure said at once, and the page offers a retry.
})
