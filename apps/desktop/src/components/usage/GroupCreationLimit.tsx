import { resourceOfferLabel } from '@/lib/usage/resourceOffer'
import { useContext } from 'react'
import { useTranslation } from 'react-i18next'
import { metadataSeparator } from '@/i18n/format'
import { openShellSettings } from '@renderer/lib/open-shell-settings'
import { ShellTabContext } from '@/lib/shellTab'
import type { ResourceItem, ResourceUsageData } from '@/lib/usage/resources'
import { atCapacity } from '@/lib/usage/useLimitItems'
import { useResourcePricing } from '@/lib/usage/useResourcePricing'
import { Button } from '../ui/Button'
import './creation-capacity.css'

export function GroupCreationLimit({ item, upgrade, onClose, refusal }: {
  item?: ResourceItem
  upgrade: ResourceUsageData['upgrade']
  onClose: () => void
  refusal?: string | null
}) {
  const { t } = useTranslation('contacts')
  const full = atCapacity(item)
  if (refusal && !full) return <div role="alert" className="gg-creation-limit">{refusal}</div>
  if (!item || item.limit === null || item.observe_only || !(item.warning || full)) return null
  const used = item.used + item.reserved
  const limit = item.limit
  if (!full) return <div className="gg-creation-limit" data-near="" role="status" data-testid="group-creation-limit">
    {t('creationLimit.groupsNear', { used, limit, left: limit - used })}
  </div>
  return <FullGroupLimit used={used} limit={limit} upgrade={upgrade} onClose={onClose} refusal={refusal} />
}

function FullGroupLimit({ used, limit, upgrade, onClose, refusal }: {
  used: number
  limit: number
  upgrade: ResourceUsageData['upgrade']
  onClose: () => void
  refusal?: string | null
}) {
  const { t } = useTranslation('contacts')
  const tabs = useContext(ShellTabContext)
  const pricing = useResourcePricing()
  const upgradeTo = upgrade?.groups_per_user
  const cleanup = tabs ? <Button size="sm" variant="ghost" className="gg-creation-action" data-testid="manage-groups"
    onClick={() => { onClose(); tabs.set('contacts') }}>{t('creationLimit.cleanup')}</Button> : t('creationLimit.cleanup')
  const offer = pricing && upgrade?.groups_label && upgradeTo != null && upgradeTo > used
    ? <Button size="sm" variant="ghost" className="gg-creation-action" data-testid="upgrade-groups"
        onClick={() => { onClose(); openShellSettings('subscriptions') }}>
        {t('creationLimit.upgrade', { label: upgrade.groups_label })}
      </Button> : null
  return <div className="gg-creation-limit" role={refusal ? 'alert' : 'status'} data-testid="group-creation-limit">
    {refusal ? <div>{refusal}</div> : t(used > limit ? 'creationLimit.over' : 'creationLimit.full', { used, limit, label: t('creationLimit.group') })}
    {refusal ? <>{offer}{offer && metadataSeparator()}{cleanup}</> : offer ? <>
      {offer}{t('creationLimit.capacity', { amount: upgradeTo })}{cleanup}{t('creationLimit.end')}
    </> : <>
      {t('creationLimit.first')}{cleanup}{t('creationLimit.again')}
      {pricing && <>{t('creationLimit.moreGroups')}<a className="gg-creation-action" href={pricing} target="_blank" rel="noreferrer">
        {t('creationLimit.team', { label: resourceOfferLabel() })}</a>{t('creationLimit.end')}</>}
    </>}
  </div>
}
