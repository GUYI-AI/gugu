import type { ConnectionApplication, ConnectionOperation, ConnectionReceipt } from '@gugu/core/cloud/connections'

/** Public integration metadata of the owner's connection service, as the renderer reads it. */
export type ConnectionMetadataItem = {
  owner_user_id: string; domain: 'integrations'; resource_key: string
  device_id: string | null; revision: string; data: Record<string, unknown>
  body_item_id: string | null; body_sha256: string | null; deleted_at: string | null
  observed_at: string | null; updated_at: string; stale_at?: string | null
  source?: { scopeKey: string; resourceKey: string }
}
export type ConnectionMetadataSnapshot = {
  version: 1; revision: string; items: ConnectionMetadataItem[]
  application: ({ operationId: string; revision: string; domain: string; resourceKey: string; status: 'pending' | 'failed'; errorCode: string | null; terminal?: boolean }
    & Partial<Omit<ConnectionApplication,'status' | 'resourceKey'>> & { wireStatus?: ConnectionApplication['status'] })[]
}
/** One change to a metadata row, keyed by its renderer resource key (owner-connection-store maps it to the service's scope/key). */
export type ConnectionMetadataChange = {
  operationId: string; domain: 'integrations'; key: string; expectedRevision: string
  operation: ConnectionOperation; data?: Record<string, unknown>; deviceId?: string | null
}
export type ConnectionMetadataReceipt = Pick<ConnectionReceipt, 'operationId' | 'revision' | 'status'> & { terminal?: boolean }

export interface ConnectionMetadataStore {
  ownerId: string
  deviceId?: string
  authorityEpoch?: string
  snapshot(): Promise<ConnectionMetadataSnapshot>
  peekSnapshot?(): ConnectionMetadataSnapshot | undefined
  collection(domain: 'integrations'): Promise<ConnectionMetadataItem[]>
  body(item: ConnectionMetadataItem): Promise<Uint8Array>
  peekBody?(item: ConnectionMetadataItem): Uint8Array | undefined
  assertCurrent(): void | Promise<void>
  invalidate(): void
  change(item: ConnectionMetadataItem, operation: 'remove' | 'enable' | 'disable'): Promise<ConnectionMetadataReceipt>
  save(item: ConnectionMetadataItem, data: Record<string, unknown>): Promise<ConnectionMetadataReceipt>
}

export const connectionMetadataKey = (store: ConnectionMetadataStore) =>
  JSON.stringify([store.ownerId,'owner-connections',store.authorityEpoch ?? null,store.deviceId ?? null])

export function connectionMetadataCollection(snapshot: ConnectionMetadataSnapshot, deviceId?: string) {
  return snapshot.items.filter(row => row.domain === 'integrations' && !row.deleted_at
    && row.resource_key !== '__collection__' && !row.resource_key.startsWith('__collection__:')
    && (!deviceId || row.device_id === deviceId))
}
