import { useState } from 'react'
import type { Device } from '@gugu/core/shared/types/chat'
import type { MarketShelf, ShelfKind } from '../../../edition-api/contract/renderer'
import { installPhoneShelf } from '@/components/appSlot/phoneApps'
import { sessionSkinClassName } from '@/components/sessionpage/sessionSkin'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { expertCatalog } from '@/lib/experts'
import { useReplica } from '@/lib/replica'
import { useAuth } from '@/store/auth'
import { useTheme } from '@/store/theme'
import { installedApps, PHONE_HOST, useInstalledApps } from '@renderer/features/apps/installed-apps'
import { composerDrafts } from '@renderer/features/sessions/composer-drafts'
import { pickExpert } from '@renderer/features/sessions/expert-choice'
import { managementAgent } from '@renderer/lib/stores/agent-replicas'
import { mobileCreationDraftKey } from '../agent-watch/create-session-draft'
import { marketDeviceHost } from './marketDeviceHost'
import { PhoneMarketAgentDetail } from './PhoneMarketAgents'
import '@/session/renderer/index.css'

/** The extra shelf on the phone, one tab of it. What cannot run on a phone goes to a computer the person picks. */
export function PhoneMarketShelf({ shelf, tab, devices, catalogHost, onCreateAgent }: {
  shelf: MarketShelf; tab: ShelfKind; devices: readonly Device[]; catalogHost: Device | null; onCreateAgent?: () => void
}) {
  const { theme } = useTheme()
  const owner = useAuth().user?.id
  const here = useInstalledApps(PHONE_HOST)
  const [agentId, setAgentId] = useState<string | null>(null)
  const agent = useReplica(managementAgent, agentId && catalogHost ? [catalogHost.device_id, agentId] : null)
  const install = async (listing: string, deviceId?: string) => {
    const device = deviceId && devices.find((one) => one.device_id === deviceId)
    if (device) {
      const { api, key } = marketDeviceHost(device).extensions
      const outcome = await api.installShelfApp({ listing, automatic: false })
      if (outcome === 'confirmed') await installedApps.refresh(key)
      return outcome
    }
    const outcome = await installPhoneShelf(shelf.read, listing, false)
    if (outcome === 'confirmed') await installedApps.refresh(PHONE_HOST)
    return outcome
  }
  const useExpert = owner && onCreateAgent ? (marketId: string, prompt?: string) => {
    const reading = expertCatalog.peek()
    const expert = reading.state === 'value' ? reading.value.experts.find((row) => row.marketId === marketId) : undefined
    if (!expert) return
    const key = mobileCreationDraftKey(owner)
    pickExpert(key, expert)
    if (prompt) composerDrafts.set(key, [composerDrafts.get(key), prompt].filter(Boolean).join('\n'))
    onCreateAgent()
  } : undefined
  return <div className={sessionSkinClassName(theme)} data-testid="phone-market-shelf">
    <SessionUiTheme theme={theme} skin>
      <shelf.Page phone tab={tab} query="" install={install} useExpert={useExpert}
        openAgent={catalogHost ? setAgentId : undefined}
        installed={here.state === 'value' ? here.value.manifests.map(({ id, version }) => ({ id, version })) : undefined}
        computers={devices.map((device) => ({ id: device.device_id, label: device.label || device.hostname, online: device.is_online !== false }))} />
    </SessionUiTheme>
    {agent.state === 'value' && agent.value && <PhoneMarketAgentDetail agent={agent.value} targets={devices} onClose={() => setAgentId(null)} />}
  </div>
}
