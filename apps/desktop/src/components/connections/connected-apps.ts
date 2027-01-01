import type { IntegrationMetadata } from '@/session/renderer/features/integrations/integrations-provider'
import type { ConnectorState } from '@/components/connections/connector-status'
import type { IntegrationCatalogMetadata } from '@gugu/session-plugins/integration-summaries'

export type ApplicationConnectionState = ConnectorState | 'paused' | 'retrying'
export type ConnectedApp = { id: string; name: string; description: string; integration?: IntegrationMetadata; state: ApplicationConnectionState; saved: boolean; catalog?: IntegrationCatalogMetadata; connectionStatus?: string }

/** Legacy snapshots used the internal default credential key as an account name. */
export function connectionAccountDisplayName(value: unknown): string | null {
  const name = typeof value === 'string' ? value.trim() : ''
  return name && name !== 'default' ? name : null
}

/** Normalize each provider's real connection state before displaying, counting or sorting apps. */
export function connectedApps(items: readonly IntegrationMetadata[],
  stateFor: (id: string) => ConnectorState = () => 'notConnected', configured: Record<string, boolean | undefined> = {}): ConnectedApp[] {
  const apps = new Map(items.map(integration => [integration.id, { id: integration.id, name: integration.name,
    description: integration.description ?? '', catalog: integration.catalog,
    integration, state: stateFor(integration.id), saved: !!configured[integration.id] } as ConnectedApp]))
  return [...apps.values()]
}
