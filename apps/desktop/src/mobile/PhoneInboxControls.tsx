import type { ReactNode } from 'react'
import { Button } from '@/components/ui/Button'
import { useNetworkOnline } from '@/hooks/useNetworkOnline'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { CLISpinner } from '@renderer/lib/components/cliSpinner'
import { PhoneOwnServerButton } from '@/pages/login/OwnServer'
import { NotConnected } from '@/components/connection/LinkDown'
import { FilterControls } from '@renderer/features/sidebar/sidebar-conversation-filters'

export function PhoneInboxTitle({ runningFilter }: { runningFilter?: ReactNode }) {
  return (
    <span className="gg-phone-inbox-title">
      <FilterControls phone />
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
