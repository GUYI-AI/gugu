import { useTranslation } from 'react-i18next'
import type { wakeCreditPrompt } from '@/lib/billing/creditExhaustion'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { RefreshCw } from '@/lib/icons'

export function CloudWakeAction({ credit, retry }: { credit: ReturnType<typeof wakeCreditPrompt>; retry?: () => void }) {
  const { t } = useTranslation('common')
  if (credit) return credit.action ? <Button size="sm" variant="ghost" onClick={credit.action.onClick}>{credit.action.label}</Button> : null
  return retry ? <IconButton size="md" aria-label={t('connection.retry')} title={t('connection.retry')} data-testid="agent-watch-cloud-computer-retry" onClick={retry}>
    <RefreshCw />
  </IconButton> : null
}
