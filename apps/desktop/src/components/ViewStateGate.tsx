import { type ReactNode, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { viewStateCache } from '../session/renderer/lib/stores/view-state-cache'
import { useSelect } from '../lib/selectStore'
import { readAccountViewState, viewStateFailed } from '../lib/session/viewStateReading'
import { accountProcessHome } from '../lib/devices/accountProcessHome'
import { useAuth } from '../store/auth'
import { platform } from '../platform'
import { FullScreenLoader } from './FullScreenLoader'
import { prewarmEmdashAssets } from './sessionpage/EmdashSessionFrame'
import { Button } from './ui/Button'
import './ViewStateGate.css'

/**
 * @@@view-state-gate - nothing of an account is drawn before its view state is here (@@@view-state-held): drawn over
 * entries not read, the page would write empty ones over what the person left.
 */
export function ViewStateGate({ account, children }: { account: string; children: ReactNode }) {
  const { t } = useTranslation('main')
  const { logout } = useAuth()
  const held = useSelect(viewStateCache.changes, () => viewStateCache.holds(account))
  const failed = useSelect(viewStateFailed, (failedAccount) => failedAccount === account)
  const moving = useSyncExternalStore(accountProcessHome.subscribe, () => accountProcessHome.home()?.moving ?? false)
  const [attempt, setAttempt] = useState(0)
  useLayoutEffect(() => readAccountViewState(account), [account, attempt])
  // The session page's code loads while the read waits, not after it.
  useLayoutEffect(() => { if (platform.kind === 'electron' && platform.capabilities.sessionHost) prewarmEmdashAssets() }, [])

  if (held) return children
  if (!failed) return <>
    <FullScreenLoader />
    {moving && <p role="status" className="gg-view-state-moving">{t('shell.accountDataMoving')}</p>}
  </>
  return (
    <div className="gg-view-state-failed" role="alert" data-testid="view-state-failed">
      <p>{t('shell.accountDataFailed')}</p>
      <div>
        <Button onClick={() => setAttempt((n) => n + 1)}>{t('shell.accountDataRetry')}</Button>
        <Button variant="ghost" onClick={() => { void logout() }}>{t('shell.accountDataSignOut')}</Button>
      </div>
    </div>
  )
}
