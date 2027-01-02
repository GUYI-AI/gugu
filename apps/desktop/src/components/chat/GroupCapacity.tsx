import { useTranslation } from 'react-i18next'
import { useMobileShell } from '@/hooks/useMobileShell'
import { useAccountCanPurchase } from '@/lib/billing/purchaseFact'
import type { ResourceItem } from '@/lib/usage/resources'
import { atCapacity, useGroupLimits } from '@/lib/usage/useLimitItems'
import { useResourcePricing } from '@/lib/usage/useResourcePricing'
import { openShellSettings } from '@renderer/lib/open-shell-settings'
import { Button } from '../ui/Button'
import '../usage/creation-capacity.css'

const MEMBERS = ['group_members']

export function GroupCapacity({ chatId, owner, management = false }: { chatId: string; owner: boolean; management?: boolean }) {
  const { t } = useTranslation('contacts')
  const mobile = useMobileShell()
  const canBuy = useAccountCanPurchase()
  const pricing = useResourcePricing()
  const { members, bots } = useGroupLimits(chatId, true, management ? MEMBERS : undefined)
  const rows = (management ? [members] : [members, bots])
    .filter((row): row is ResourceItem => !!row?.message && !row.observe_only && (atCapacity(row) || row.warning))
  if (!rows.length) return null
  // The owner of a full group can lift it with their own membership where the plan is what caps it: `action` is the
  // plan's advice, absent on a plan without a cap and under the group's own lower number. A phone offers no purchase.
  const liftable = (row: ResourceItem) => owner && canBuy && row === members && !!row.action
    && row.used + row.reserved === row.limit && (mobile || !!pricing)
  return <div role="status" data-testid="group-capacity"
    className="gg-group-capacity" data-management={management || undefined} data-phone={mobile || undefined}>
    {rows.map(row => <div key={row.key} className="gg-creation-limit" data-near={!atCapacity(row) || undefined}>
      {!liftable(row) ? row.message : <>
        {t('creationLimit.membersFull', { used: row.limit, limit: row.limit })}
        {pricing && <>{t('creationLimit.membersUnlimited')}<Button size="sm" variant="ghost" className="gg-creation-action"
          data-testid="upgrade-group-members" onClick={() => openShellSettings('subscriptions')}>
          {t('creationLimit.membersUpgrade')}</Button></>}
        {t('creationLimit.end')}
      </>}
    </div>)}
  </div>
}
