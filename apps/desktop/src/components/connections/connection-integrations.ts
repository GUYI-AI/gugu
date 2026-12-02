import { integrationIcons } from '@gugu/session-plugins/integration-icons'
import { builtinIntegrationSummary, readIntegrationCatalogMetadata } from '@gugu/session-plugins/integration-summaries'
import { connectionMetadataCollection, type ConnectionMetadataStore, type ConnectionMetadataItem, type ConnectionMetadataSnapshot } from '@/lib/connection-metadata'
import { ConnectionError } from '@gugu/core/cloud/connections'
import type { IntegrationMetadata } from '@/session/renderer/features/integrations/integrations-provider'
import { connectionMetadataView } from './connection-metadata-view'

const icons: Partial<Record<string, IntegrationMetadata['icon']>> = integrationIcons

/** Catalogs and saved account metadata come from the same complete cloud
 * collection. Reading authorization status never verifies credentials. */
export function integrationListCopy(id: string,name: unknown,description: unknown,locale: string) {
  const builtin = builtinIntegrationSummary(id,locale)
  if (builtin) return { ...builtin,summaryNameMissing: false }
  const displayName = typeof name === 'string' ? name.trim() : ''
  const summaryNameMissing = !displayName || displayName === id
  return { name: summaryNameMissing ? locale === 'zh-CN' ? '应用' : 'Application' : displayName,
    description: typeof description === 'string' ? description : '',summaryNameMissing }
}
function assertCatalogReadable(snapshot: ConnectionMetadataSnapshot | undefined,row: ConnectionMetadataItem) {
  if (row.stale_at) throw new ConnectionError('stale','CONNECTION_RESOURCE_STALE')
  if (snapshot?.application.some(change => change.domain === 'integrations' && change.resourceKey === row.resource_key && change.status === 'failed'))
    throw new ConnectionError('application-failed','CONNECTION_APPLICATION_FAILED')
}
export function parseConnectionIntegrations(rows: ConnectionMetadataItem[],snapshot: ConnectionMetadataSnapshot,locale: string) {
  rows = rows.filter(row => !row.deleted_at)
  const items: IntegrationMetadata[] = rows.filter(row => row.resource_key.startsWith('catalog:')).map(row => ({
    id: String(row.data.providerId),catalogVersion: row.body_sha256 ?? row.revision,...integrationListCopy(String(row.data.providerId),row.data.displayName,row.data.description,locale),
    catalog: readIntegrationCatalogMetadata(row.data.catalog),
    websiteUrl: '',features: [],disconnectCredentialLabel: undefined,
    capabilities: { requiresRepositoryUrl: false,supportsIssueContext: false },auth: { methods: [] },
    icon: icons[String(row.data.providerId)] ?? { kind: 'svg',variants: [] },abilities: [],playbooks: [],multiAccount: false,metadataOnly: true,
  }))
  return connectionMetadataView(items,rows,snapshot)
}

function parseIntegrationBody(row: ConnectionMetadataItem,id: string,locale: string,bytes: Uint8Array): IntegrationMetadata {
  const data: { version?: unknown; 'zh-CN'?: unknown; en?: unknown } =
    JSON.parse(new TextDecoder('utf-8',{ fatal: true }).decode(bytes))
  const item = data[locale === 'zh-CN' ? 'zh-CN' : 'en'] as (Omit<IntegrationMetadata, 'name' | 'description' | 'auth'> & {
    name?: unknown; description?: unknown; auth?: IntegrationMetadata['auth']
  }) | null | undefined
  if (data.version !== 1 || !item || item.id !== id || typeof item.name !== 'string' || item.description !== undefined && typeof item.description !== 'string' || !item.auth || !Array.isArray(item.auth.methods)) throw new Error('CONNECTION_INTEGRATION_UNAVAILABLE')
  return { ...item,auth: item.auth,...integrationListCopy(id,item.name === id ? row.data.displayName : item.name,item.description,locale),icon: icons[id] ?? item.icon }
}
export function peekConnectionIntegration(panel: ConnectionMetadataStore | undefined,id: string | undefined,locale: string) {
  if (!panel || !id) return undefined
  const snapshot = panel.peekSnapshot?.()
  const row = snapshot && connectionMetadataCollection(snapshot,panel.deviceId).find(row => row.resource_key === `catalog:${id}`)
  const bytes = row && panel.peekBody?.(row)
  if (!row || !bytes) return undefined
  try { assertCatalogReadable(snapshot,row); return parseIntegrationBody(row,id,locale,bytes) } catch { return undefined }
}

/** One application's full entry, from its catalog body; kept by the `connectionIntegrationDetail` replica. */
export async function readConnectionIntegration(panel: ConnectionMetadataStore,id: string,locale: string): Promise<IntegrationMetadata> {
  const snapshot = panel.peekSnapshot?.()
  const localRow = snapshot?.items.find(item => item.domain === 'integrations' && item.resource_key === `catalog:${id}`)
  if (localRow) assertCatalogReadable(snapshot,localRow)
  let rows: ConnectionMetadataItem[]
  try { rows = await panel.collection('integrations') }
  catch (error) {
    // A publication failure does not erase previously published applications.
    rows = connectionMetadataCollection(await panel.snapshot(),panel.deviceId)
    if (!rows.some(row => row.resource_key.startsWith('catalog:'))) throw error
  }
  const row = rows.find(row => row.resource_key === `catalog:${id}`)
  if (!row) throw new Error('CONNECTION_INTEGRATION_UNAVAILABLE')
  assertCatalogReadable(panel.peekSnapshot?.(),row)
  return parseIntegrationBody(row,id,locale,await panel.body(row))
}
