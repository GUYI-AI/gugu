import type { ConnectionMetadataStore } from '@/lib/connection-metadata'
import type { IntegrationMetadata } from '@/session/renderer/features/integrations/integrations-provider'
import { builtinIntegrationSummary } from '@gugu/session-plugins/integration-summaries'
import { useReplicas } from '@/lib/replica'
import { integrationListCopy } from './connection-integrations'
import { connectionIntegrationDetail,registerConnectionStore } from './connection-reads'

export const EMPTY_INTEGRATION_SUMMARIES: IntegrationMetadata[] = []

const lacksSummary = (item: IntegrationMetadata,locale: string) =>
  item.metadataOnly && !builtinIntegrationSummary(item.id,locale) && (!item.description || item.name === item.id || item.summaryNameMissing)

/** The list's missing names and descriptions, from the detail's own entry (`connectionIntegrationDetail`); optional enrichment. */
export function useConnectionSummaries(panel: ConnectionMetadataStore | undefined,items: IntegrationMetadata[],locale: string): IntegrationMetadata[] {
  const storeKey = panel ? registerConnectionStore(panel) : null
  const missing = storeKey ? items.filter(item => lacksSummary(item,locale)) : []
  const readings = useReplicas(connectionIntegrationDetail,missing.map(item => [storeKey!,item.id,item.catalogVersion ?? null,locale] as [string,string,string | null,string]))
  const read = new Map(missing.map((item,index) => {
    const reading = readings[index]!
    return [item.id,reading.state === 'value' ? reading.value : null] as const
  }))
  return items.map(item => {
    const detail = read.get(item.id) ?? null
    const name = detail && (item.summaryNameMissing || item.name === item.id) ? detail.name : item.name
    return { ...item,...integrationListCopy(item.id,name,item.description || detail?.description,locale) }
  })
}
