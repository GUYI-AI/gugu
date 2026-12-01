import { useState } from 'react'
import '@/components/connections/connection-copy'
import { retryOf } from '@/lib/replica'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { RefreshFailed } from '@/components/ui/RefreshFailed'
import { SettingsGroup,SettingsPage,SettingsRow } from '@/components/settings/SettingsPrimitives'
import { AppConnectionHero } from '@/components/connections/AppConnectionHero'
import { connectionAccountDisplayName,type ConnectedApp } from '@/components/connections/connected-apps'
import { WechatAppConnection } from '@/components/settings/channels/WechatAppConnection'
import { useDevicesStore } from '@/store/devicesContext'
import { ChevronLeft } from '@/lib/icons'
import { IntegrationIcon } from '@/session/renderer/features/integrations/integration-icon'
import { useIntegrationsContext } from '@/session/renderer/features/integrations/integrations-provider'
import type { LibraryHost } from '@/session/renderer/features/library/library-host'
import { useShowModal } from '@/session/renderer/lib/modal/modal-provider'
import { PageHead } from '@/components/connections/PageHead'
import type { ConnectionMetadataItem } from './connection-metadata'
import { notify } from '@/lib/notices'
import { connectionActionNoticeScope,reportConnectionActionFailure } from './connection-action-notice'
import { connectionMetadataCollection } from './connection-metadata'
import { useOwnerConnectionsReading } from './connection-replicas'
import { useConnectionMutationAllowed } from './connection-mutation-context'
import { AppConnectionListPlaceholder } from '@/components/connections/AppConnectionHero'
import type { ConnectionRoute } from '@gugu/core/cloud/connectionRouting'
import { OwnerConnectorMarketDetail } from './OwnerConnectorMarketDetail'

export function OwnerConnectorDetail({ host,app,deviceId,panelNavigation,market = false,connectOnly = false,route,onBack }: {
  host: LibraryHost; app: ConnectedApp; deviceId: string | null; panelNavigation: boolean; market?: boolean; connectOnly?: boolean; route?: ConnectionRoute; onBack(): void
}) {
  const { t } = useTranslation('connections'),copy = useTranslation('connections').t
  const devices = useDevicesStore(),data = useIntegrationsContext()
  const connected = connectOnly && app.state === 'connected'
  const canMutate = useConnectionMutationAllowed()
  const allowed = canMutate && !(app.connectionStatus && app.state === 'checking')
  const [busy,setBusy] = useState<string | null>(null)
  const showSetup = useShowModal('integrationSetupModal'),showGithub = useShowModal('githubConnectModal'),showConfirm = useShowModal('confirmActionModal')
  // This provider's saved accounts: a selection of the owner snapshot (`collection('integrations')` is that filter of it).
  const snapshot = useOwnerConnectionsReading(market || connectOnly ? undefined : host.connectionMetadata)
  const accounts = snapshot.state === 'value'
    ? connectionMetadataCollection(snapshot.value).filter(row => row.data.providerId === app.id && typeof row.data.accountId === 'string') : null
  const where = (row: ConnectionMetadataItem) => row.source?.scopeKey === 'platform' ? copy('platform')
    : devices.devices.find(device => device.device_id === row.device_id)?.label || copy('device')
  const mutate = async (row: ConnectionMetadataItem,operation: 'remove' | 'default') => {
    const after = connectionActionNoticeScope()
    setBusy(row.resource_key)
    try {
      if (operation === 'remove') await host.connectionMetadata!.change(row,'remove')
      else await host.connectionMetadata!.save(row,{ providerId: row.data.providerId,accountId: row.data.accountId,isDefault: true })
    } catch (failure) { reportConnectionActionFailure(failure,{ ownerId: host.connectionMetadata?.ownerId,provider: app.id,after,
      title: copy(operation === 'remove' ? 'disconnectFailed' : 'defaultFailed',{ name: app.name }) }) }
    finally { setBusy(null); data.reloadConnections() }
  }
  const connect = () => {
    const platform = app.integration?.auth.methods.some(method => (method.kind === 'form' || method.kind === 'mcp-oauth') && method.custody === 'platform')
    if (!platform && !deviceId) { notify({ tier: 'error',title: copy('chooseAppDevice',{ name: app.name }) }); return }
    if (app.id === 'github') showGithub({ host })
    else showSetup({ integration: app.id,host })
  }
  if (market) return <OwnerConnectorMarketDetail app={app} host={host} route={route} deviceId={deviceId} readOnly={!allowed || !!busy} onClose={onBack} />
  return <SettingsPage data-testid="owner-connector-detail">
    {!panelNavigation ? <div><Button size="sm" variant="ghost" onClick={onBack}><ChevronLeft size={16} />{t('connectors.title')}</Button></div> : null}
    <PageHead title={app.name} />
    {app.integration ? <AppConnectionHero icon={<IntegrationIcon provider={app.id} icon={app.integration.icon} size={56} />}
      description={app.description} label={t(connected ? 'connectors.connected' : app.saved ? 'connectors.reconnect' : 'connectors.connect')}
      onConnect={connect} disabled={!allowed || connected} /> : null}
    {app.id === 'wechat' ? <fieldset className="contents" disabled={!allowed}><WechatAppConnection connectOnly={connectOnly} /></fieldset> : null}
    {app.connectionStatus ? <p role="status">{app.name} : {app.connectionStatus}</p> : null}
    {!connectOnly && snapshot.state === 'error' && !accounts ? <p role="alert">{copy('readUnavailable')} <Button size="sm" variant="ghost" onClick={retryOf(snapshot)}>{t('machine.retry')}</Button></p> : null}
    {!connectOnly && !accounts && snapshot.state !== 'error' ? <AppConnectionListPlaceholder /> : null}
    {/* Read before, its read again failing: the accounts read stay, the failure said with a retry (❌ drawn as current). */}
    {!connectOnly && snapshot.state === 'value' ? <RefreshFailed reading={snapshot} /> : null}
    {!connectOnly && accounts?.length ? <SettingsGroup title={copy('accounts')}>
      {accounts.map(row => <SettingsRow key={JSON.stringify([host.connectionMetadata?.ownerId,row.resource_key])}
        title={connectionAccountDisplayName(row.data.displayName) ?? connectionAccountDisplayName((row.data.publicMetadata as { login?: unknown } | undefined)?.login) ?? app.name}
        description={row.source?.scopeKey === 'platform' ? copy('onPlatform') : copy('onDevice',{ device: where(row) })}
        stack control={<div className="flex flex-wrap items-center gap-2">
          {app.id === 'github' ? row.data.isDefault ? <span className="text-xs text-foreground-muted">{copy('defaultAccount')}</span>
            : <Button size="sm" variant="ghost" disabled={!allowed || busy !== null} onClick={() => void mutate(row,'default')}>{copy('makeDefault')}</Button> : null}
          <Button size="sm" variant="danger" disabled={!allowed || busy !== null} onClick={() => showConfirm({
            title: copy('disconnectTitle',{ name: app.name }),description: copy('disconnectBody',{ where: where(row) }),confirmLabel: copy('disconnect'),
            onSuccess: () => mutate(row,'remove'),
          })}>{copy('disconnect')}</Button>
        </div>} />)}
    </SettingsGroup> : null}
  </SettingsPage>
}
