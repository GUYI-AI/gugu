import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { PhoneOwnServerButton } from '@/pages/login/OwnServer'
import { NotConnected } from '@/components/connection/LinkDown'
import { useNetworkOnline } from '@/hooks/useNetworkOnline'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { CLISpinner } from '@renderer/lib/components/cliSpinner'

export function PhoneInboxTitle({ runningFilter }: { runningFilter?: ReactNode }) {
  const { t } = useTranslation('main')
  return (
    <span className="gg-phone-inbox-title">
      <span>{t('shell.messagesMobile')}</span>
      <PhoneOwnServerButton />
      <NotConnected />
      {runningFilter}
    </span>
  )
}

export function PhoneRunningFilter({ count, pressed, onToggle }: { count: number; pressed: boolean; onToggle: () => void }) {
  const { translate } = useSessionMessages()
  const online = useNetworkOnline()
  if ((!online || count === 0) && !pressed) return null
  return (
    <Button variant="ghost" className="gg-phone-running-only" data-testid="phone-running-only" aria-pressed={pressed}
      aria-label={translate('palette.activeSessions') + ' ' + count} onClick={onToggle}>
      <span><CLISpinner className="text-current" /><b>{count}</b></span>
    </Button>
  )
}
