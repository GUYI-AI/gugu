import { MachineConnectionEmpty } from '@/components/connection/MachineConnectionNotice'
import { devicesModel } from '@/store/devicesCache'
import { managementAgent, managementAgents } from '@renderer/lib/stores/agent-replicas'
import { vendorName } from '@/i18n/vendorName'
import { useState, type ReactNode } from 'react'
import { observer } from 'mobx-react-lite'
import { useTranslation } from 'react-i18next'
import type { Device } from '@gugu/core/shared/types/chat'
import { useAuth } from '@/store/auth'
import { PhoneAgentHostControl } from '../local-agent/PhoneAgentHostControl'
import { Button } from '@/components/ui/Button'
import { RefreshFailed } from '@/components/ui/RefreshFailed'
import { Sheet } from '@/components/ui/Sheet'
import { Pane, PaneHeader } from '@/components/ui/Pane'
import { ChevronLeft } from '@/lib/icons'
import { IconButton } from '@/components/ui/IconButton'
import { SettingsNote } from '@/components/settings/SettingsPrimitives'
import { PhoneMarketInstallSheet, PhoneMarketInstallSummary } from './PhoneMarketInstallSheet'
import { useMarketClosed } from '@/components/appSlot/marketShelf'
import { MarketClosedNote } from '@renderer/features/apps/panel/market-closed-note'
import { usePhoneAgentInstallTargets } from './phoneMarketTargets'
import type { AgentPayload } from '@shared/core/agents/agent-payload'
import { AppConnectionListPlaceholder } from '@/components/connections/AppConnectionHero'
import { AGENT_MARKET_CATEGORIES, agentMarketCategoryOf, type AgentMarketCategory } from '@shared/extensions/catalog'
import { queryScore } from '@shared/extensions/query-score'
import { marketAgentDescription } from '@renderer/features/apps/panel/market-agent-description'
import { marketAgentHasUpdate } from '@renderer/features/apps/panel/market-agent-install-plan'
import { LibraryHostProvider, useLibraryHost } from '@renderer/features/library/library-host'
import { compareAgents, isInstalledAgent } from '@renderer/features/settings/agents-page/agent-order'
import { InstallSection } from '@renderer/features/settings/agents-page/InstallSection'
import { useManagementAgent, useManagementAgents } from '@renderer/lib/stores/use-agents'
import { AppIcon } from '@renderer/lib/components/app-icon'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { PhoneMarketAction, PhoneMarketFilters, PhoneMarketRow } from './PhoneMarketList'
import { marketDeviceHost } from './marketDeviceHost'

type Category = 'all' | AgentMarketCategory

export const PhoneMarketAgents = observer(function PhoneMarketAgents({ device, targets, installed }: {
  device: Device | null
  targets: readonly Device[]
  installed: boolean
}) {
  const { t } = useTranslation('main')
  const { translate } = useSessionMessages()
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<Category>('all')
  const [detail, setDetail] = useState<AgentPayload | null>(null)
  const choices = (['all', ...AGENT_MARKET_CATEGORIES] as const).map(value => ({
    value, label: value === 'all' ? t('phoneMarket.all') : translate(`apps.agentCategory.${value}`),
  }))
  return <div className="phone-market" data-testid={installed ? 'phone-market-installed-agents' : 'phone-market-agents'}>
    {!installed && <PhoneMarketFilters<Category> search={t('phoneMarket.searchAgents')} query={query} onQueryChange={setQuery}
      choices={choices} category={category} onCategoryChange={setCategory} />}
    <div>
      {device ? <LibraryHostProvider value={marketDeviceHost(device)}>
        <AgentRows query={query} category={category} targets={targets} installed={installed} onOpen={setDetail} />
      </LibraryHostProvider> : <SettingsNote role="status">{t(installed ? 'phoneMarket.noInstalled' : 'phoneMarket.noAgentHost')}</SettingsNote>}
    </div>
    {detail && (installed && device
      ? <Sheet fullScreenMobile onClose={() => setDetail(null)} ariaLabel={detail.name} testId="phone-market-agent-manage">
        <AgentPane name={detail.name} onClose={() => setDetail(null)}>
          <LibraryHostProvider value={marketDeviceHost(device)}><AgentDetail id={detail.id} /></LibraryHostProvider>
        </AgentPane>
      </Sheet>
      : <PhoneMarketAgentDetail agent={detail} targets={targets} onClose={() => setDetail(null)} />)}
  </div>
})

export function PhoneMarketLocalAgents({ device }: { device: Device | null }) {
  const { t } = useTranslation('main')
  const { user } = useAuth()
  const [openPi, setOpenPi] = useState(false)
  const hasPi = !!user && device?.capabilities.runtimes.includes('pi') === true
  return <div className="phone-market">
    {!hasPi && <SettingsNote role="status">{t('phoneMarket.noInstalled')}</SettingsNote>}
    {hasPi && <PhoneMarketRow testId="phone-market-installed-pi" name="Pi" icon={<AppIcon id="pi" size={42} />}
      onOpen={() => setOpenPi(true)} />}
    {openPi && user && <Sheet fullScreenMobile onClose={() => setOpenPi(false)} ariaLabel="Pi">
      <Pane paneRole="detail" mobile className="gg-settings-detail">
        <PaneHeader mobile data-phone-header-row="" titleLevel="panel" title="Pi" leading={<IconButton size="lg" data-phone-header-round=""
          aria-label={t('settings.back')} onClick={() => setOpenPi(false)}><ChevronLeft /></IconButton>} />
        <div className="gg-settings-body"><PhoneAgentHostControl ownerId={user.id} /></div>
      </Pane>
    </Sheet>}
  </div>
}

function AgentRows({ query, category, targets, installed, onOpen }: {
  query: string
  category: Category
  installed: boolean
  targets: readonly Device[]
  onOpen(agent: AgentPayload): void
}) {
  const { t } = useTranslation('main')
  const { locale, translate } = useSessionMessages()
  const host = useLibraryHost()
  const agents = useManagementAgents()
  if (agents.state !== 'value') {
    if (host.remote?.online === false || agents.state === 'error') return <MachineConnectionEmpty
      reason={t(host.remote?.online === false ? 'phoneMarket.deviceOffline' : 'phoneMarket.agentUnavailable')}
      onRetry={() => retryAgentReading(host.remote?.deviceId ?? null, machine => managementAgents.reread(machine))} />
    return <AppConnectionListPlaceholder />
  }
  const rows = [...agents.value].sort(compareAgents).flatMap(agent => {
    const local = agent.reading !== undefined && isInstalledAgent(agent)
    const present = local || !installed && targets.some(device => device.capabilities.runtimes.includes(agent.id))
    const description = marketAgentDescription(agent, locale)
    if ((installed && !local) || (category !== 'all' && agentMarketCategoryOf(agent.id) !== category)) return []
    if (query.trim() && !queryScore(query, [agent.id, agent.name, agent.publisher, agent.publisher && vendorName(agent.publisher), description].join(' '))) return []
    return [{ agent, present, description, update: local && marketAgentHasUpdate(agent) }]
  })
  return <>
    <RefreshFailed reading={agents} />
    {rows.map(({ agent, present, description, update }) =>
      <PhoneMarketRow key={agent.id} testId={`phone-market-agent-${agent.id}`} name={agent.name} description={description}
        icon={<AppIcon id={agent.id} size={42} />} onOpen={() => onOpen(agent)}
        action={present ? <span className="phone-market-status">{update ? translate('agentsPage.updateAvailable') : t('phoneMarket.installed')}</span>
          : <PhoneMarketAction label={t('phoneMarket.install')} name={agent.name} onClick={() => onOpen(agent)} />} />)}
    {!rows.length && <SettingsNote role="status">{t(installed ? 'phoneMarket.noInstalled' : 'phoneMarket.noResults')}</SettingsNote>}
  </>
}

function AgentPane({ name, onClose, children }: { name: string; onClose(): void; children: ReactNode }) {
  const { t } = useTranslation('main')
  return <Pane paneRole="detail" mobile className="gg-settings-detail">
    <PaneHeader mobile data-phone-header-row="" titleLevel="panel" title={name} leading={<IconButton size="lg" data-phone-header-round="" shape="pill"
      aria-label={t('settings.back')} onClick={onClose}><ChevronLeft /></IconButton>} />
    <div className="gg-settings-body phone-market">{children}</div>
  </Pane>
}

export function PhoneMarketAgentDetail({ agent, targets, onClose }: { agent: AgentPayload; targets: readonly Device[]; onClose(): void }) {
  const { t } = useTranslation('main')
  const { translate, locale } = useSessionMessages()
  const [choosing, setChoosing] = useState(false)
  const rows = usePhoneAgentInstallTargets(agent.id, targets)
  const shut = useMarketClosed('agent', agent.id)
  const category = translate(`apps.agentCategory.${agentMarketCategoryOf(agent.id)}`)
  return <Sheet fullScreenMobile onClose={onClose} ariaLabel={agent.name} testId="phone-market-agent-detail">
    <AgentPane name={agent.name} onClose={onClose}>
      <PhoneMarketRow name={agent.name} description={agent.publisher && vendorName(agent.publisher)}
        icon={<AppIcon id={agent.id} size={42} />} testId="phone-market-agent-detail-title" />
      <p className="phone-market-agent-description">{marketAgentDescription(agent, locale)}</p>
      {shut ? <MarketClosedNote text={shut} /> : <Button variant="primary" className="phone-market-install-submit" data-testid="phone-market-agent-install"
        onClick={() => setChoosing(true)}>{t('phoneMarket.install')}</Button>}
      <PhoneMarketInstallSummary rows={rows} />
      <dl className="phone-market-agent-facts">
        {agent.latestVersion && <div><dt>{t('phoneMarket.latestVersion')}</dt><dd>{agent.latestVersion}</dd></div>}
        {agent.publisher && <div><dt>{t('phoneMarket.publisher')}</dt><dd>{vendorName(agent.publisher)}</dd></div>}
        <div><dt>{t('phoneMarket.categories')}</dt><dd>{category}</dd></div>
      </dl>
    </AgentPane>
    {choosing && <PhoneMarketInstallSheet rows={rows} onClose={() => setChoosing(false)} />}
  </Sheet>
}

function AgentDetail({ id }: { id: string }) {
  const { t } = useTranslation('main')
  const { locale } = useSessionMessages()
  const host = useLibraryHost()
  const reading = useManagementAgent(id)
  const loaded = reading.state === 'value' ? reading.value : undefined
  if (!loaded && (host.remote?.online === false || reading.state === 'error' || loaded === null)) {
    return <MachineConnectionEmpty reason={t(host.remote?.online === false ? 'phoneMarket.deviceOffline' : 'phoneMarket.agentUnavailable')}
      onRetry={() => retryAgentReading(host.remote?.deviceId ?? null, machine => managementAgent.reread(machine, id))} />
  }
  if (!loaded) return <AppConnectionListPlaceholder />
  const agent = loaded
  return <>
    <PhoneMarketRow name={agent.name} description={marketAgentDescription(agent, locale)}
      icon={<AppIcon id={id} size={42} />} testId="phone-market-agent-detail-title" />
    {host.remote?.online === false && <SettingsNote role="status">{t('connection.computerOffline', { ns: 'common' })}</SettingsNote>}
    <fieldset className="contents" disabled={host.remote?.online === false}>
      <InstallSection agentId={id} agentPayload={agent} installOptions={agent.installOptions} />
    </fieldset>
  </>
}


async function retryAgentReading(machine: string | null, read: (machine: string | null) => Promise<unknown>) {
  if (machine) {
    await devicesModel.refresh()
    const devices = devicesModel.peek()
    if (devices.state !== 'value' || devices.error || !devices.value.some(device => device.device_id === machine && device.is_online)) return false
  }
  return Boolean(await read(machine))
}
