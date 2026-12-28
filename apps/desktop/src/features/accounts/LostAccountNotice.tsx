import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useToast } from '@/components/toastContext'
import { rendererLogger } from '@/lib/log'
import { sessionCoordinator } from '@/lib/sessionCoordinator'
import { spaces } from './spaces'

/** The account shown in the place of one whose sign-in ended says which one that was (sessionCoordinator.takeLostAccount). */
export function LostAccountNotice(): null {
  const { t } = useTranslation('main')
  const { toast } = useToast()
  useEffect(() => {
    const lost = sessionCoordinator.takeLostAccount()
    if (!lost) return
    spaces.refresh().then(() => {
      const row = spaces.getSnapshot().find(space => space.accountId === lost)
      toast(t('shell.accountSignInEnded', { account: row?.name ?? row?.email ?? '' }), 'warning')
    }, (error: unknown) => rendererLogger('accounts/lost-notice').error({ error: String(error) }, 'the account that lost its sign-in could not be named'))
  }, [t, toast])
  return null
}
