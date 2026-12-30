import { useTranslation } from 'react-i18next'
import { sitePage } from '@gugu/core/shared/siteOrigin'
import { useMobileShell } from '@/hooks/useMobileShell'
import { useAccountCanPurchase } from '@/lib/billing/purchaseFact'
import { billingLinksAvailable } from '@/lib/appLinks'
import { useCapability } from '@/lib/installationCapabilities'
import type { ResourceItem } from '@/lib/usage/resources'
import { atCapacity, useGroupLimits } from '@/lib/usage/useLimitItems'

export function GroupCapacity({ chatId }: { chatId: string }) {
  const { t, i18n } = useTranslation('settings')
  const mobile = useMobileShell()
  const billing = useCapability('billing')
  const canBuy = useAccountCanPurchase()
  const { members, agents, bots } = useGroupLimits(chatId, true)
  const rows = [members, agents, bots].filter((row): row is ResourceItem => !!row?.message && (atCapacity(row) || row.warning))
  if (!rows.length) return null
  const compare = !mobile && billing && canBuy && billingLinksAvailable() && rows.some(atCapacity)
    ? sitePage(i18n.language.startsWith('zh') ? 'zh/pricing' : 'en/pricing') : null
  return <div role="status" data-testid="group-capacity" className="text-[length:var(--font-caption)] leading-[var(--lh-caption)] text-[var(--text-secondary)]"
    style={{ padding: mobile ? '10px 20px 2px' : '10px 26px 2px' }}>
    {rows.map((row, index) => <div key={row.key}>
      {row.message}
      {compare && index === 0 && <> <a className="underline underline-offset-2" href={compare} target="_blank" rel="noreferrer">{t('usage.resources.compare')}</a></>}
    </div>)}
  </div>
}
