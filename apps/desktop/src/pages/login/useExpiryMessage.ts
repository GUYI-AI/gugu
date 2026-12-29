import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSpaces } from '@/features/accounts/spaces'
import { sessionCoordinator } from '../../lib/sessionCoordinator'

/** What the login page says once a sign-in ended. It names the account when this device kept it: with one account kept
 *  here, no other screen is left to say which one it was. The dialog over a signed-in window names nothing: that
 *  window's own notice does (LostAccountNotice). */
export function useExpiryMessage(onPage: boolean, expired: boolean): string {
  const { t } = useTranslation('main')
  const [endedId, setEndedId] = useState<string | null>(null)
  useEffect(() => {
    if (!onPage || !expired) return
    const lost = sessionCoordinator.takeLostAccount()
    if (lost) setEndedId(lost)
  }, [onPage, expired])
  const ended = useSpaces(endedId).find(space => space.accountId === endedId)
  const account = ended?.name ?? ended?.email
  return account ? t('shell.accountSignInEnded', { account }) : t('auth.sessionExpired')
}
