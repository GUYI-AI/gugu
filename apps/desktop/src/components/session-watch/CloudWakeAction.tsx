import { useTranslation } from 'react-i18next'
import type { wakeCreditPrompt } from '@/lib/billing/creditExhaustion'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { RefreshCw } from '@/lib/icons'

/** `lost`: the provider reclaimed this cloud computer (`computer_lost`); a retry cannot bring it back, so none is offered. */
export function CloudWakeAction({ credit, lost, retry }: { credit: ReturnType<typeof wakeCreditPrompt>; lost?: boolean; retry?: () => void }) {
  const { t } = useTranslation('common')
  if (credit) return credit.action ? <Button size="sm" variant="ghost" onClick={credit.action.onClick}>{credit.action.label}</Button> : null
  if (lost) return null
  return retry ? <IconButton size="md" aria-label={t('connection.retry')} title={t('connection.retry')} data-testid="agent-watch-cloud-computer-retry" onClick={retry}>
    <RefreshCw />
  </IconButton> : null
}
