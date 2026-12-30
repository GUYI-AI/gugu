import { resourceOfferLabel } from '@/lib/usage/resourceOffer'
import { useTranslation } from 'react-i18next'
import { useMobileShell } from '@/hooks/useMobileShell'
import { useResourcePricing } from '@/lib/usage/useResourcePricing'
import type { ResourceItem } from '@/lib/usage/resources'
import { atCapacity, useGroupLimits } from '@/lib/usage/useLimitItems'
import '../usage/creation-capacity.css'

const MEMBERS = ['group_members']

export function GroupCapacity({ chatId, management = false }: { chatId: string; management?: boolean }) {
  const { t } = useTranslation('messaging')
  const mobile = useMobileShell()
  const pricing = useResourcePricing()
  const { usage, members, agents, bots } = useGroupLimits(chatId, true, management ? MEMBERS : undefined)
  const rows = (management ? [members] : [members, agents, bots])
    .filter((row): row is ResourceItem => !!row?.message && !row.observe_only && (atCapacity(row) || row.warning))
  if (!rows.length) return null
  // The server knows who can manage this group and supplies that person's own next step.
  // A lower custom cap can be edited in the group. A plan change is irrelevant there.
  const cap = usage?.group_limits?.group_members
  const higher = usage?.upgrade?.team_group_members
  const offer = pricing && usage?.can_manage && cap != null && members?.limit === cap
    && atCapacity(members) && higher != null && higher > cap && higher > members.used + members.reserved
  return <div role="status" data-testid="group-capacity"
    className="gg-group-capacity" data-management={management || undefined} data-phone={mobile || undefined}>
    {rows.map(row => <div key={row.key} className="gg-creation-limit" data-near={!atCapacity(row) || undefined}>
      {offer && pricing && row === members ? <>
        {row.message?.replace(/[。.]$/, '')}{t('capacity.groupOffer', { limit: higher, label: resourceOfferLabel() })}
        <a className="gg-creation-action" href={pricing} target="_blank" rel="noreferrer">{t('capacity.team', { label: resourceOfferLabel() })}</a>{t('capacity.end')}
      </> : row.message}
    </div>)}
  </div>
}
