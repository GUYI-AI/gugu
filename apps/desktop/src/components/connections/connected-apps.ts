import type { ChatChannelKind } from '@gugu/core/cloud/chatChannels'
import { refreshFailure, type Reading } from '@/lib/replica'
import type { ChatChannelsValue } from '@/components/connections/connection-replicas'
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

/**
 * Normalize each provider's real connection state before displaying, counting or sorting apps. The chat channels are the
 * `chatChannels` reading. WeChat cannot be newly connected: it is listed only for an account a reading showed connected,
 * and a read again failing keeps it listed as unchecked.
 */
export function connectedApps(items: readonly IntegrationMetadata[], services: Reading<ChatChannelsValue>,
  applicationName: (id: ChatChannelKind) => string, wechatDescription: string,
  stateFor: (id: string) => ConnectorState = () => 'notConnected', configured: Record<string, boolean | undefined> = {}): ConnectedApp[] {
  const apps = new Map(items.map(integration => [integration.id, { id: integration.id, name: integration.name,
    description: integration.description ?? '', catalog: integration.catalog,
    integration, state: stateFor(integration.id), saved: !!configured[integration.id] } as ConnectedApp]))
  const list = services.state === 'value' && !('absent' in services.value) ? services.value : null
  const connection = list?.channels.find(item => item.kind === 'wechat')
  if (!connection) return [...apps.values()]
  const health = connection.health.state
  // Unreadable, or read before and its read again failing: the health read before is not known now (❌ drawn as current).
  const failed = refreshFailure(services) !== null
  apps.set('wechat', { id: 'wechat', name: applicationName('wechat'), description: wechatDescription,
    catalog: { categoryId: 'mail', aliases: ['WeChat', '微信', 'weixin'] },
    saved: true, state: failed ? 'checkFailed' : health === 'running' ? 'connected' : health === 'starting' ? 'checking'
      : health === 'paused' ? 'paused' : health === 'retrying' ? 'retrying' : 'checkFailed' })
  return [...apps.values()]
}
