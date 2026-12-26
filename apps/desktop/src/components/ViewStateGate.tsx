import { type ReactNode, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { viewStateCache } from '../session/renderer/lib/stores/view-state-cache'
import { useSelect } from '../lib/selectStore'
import { LoadingIndicator } from '../lib/loading/LoadingIndicator'
import { readAccountViewState, viewStateMissing } from '../lib/session/viewStateReading'
import { accountProcessHome } from '../lib/devices/accountProcessHome'
import { useAuth } from '../store/auth'
import { platform } from '../platform'
import { FullScreenLoader } from './FullScreenLoader'
import { prewarmEmdashAssets } from './sessionpage/EmdashSessionFrame'
import { Button } from './ui/Button'
import './ViewStateGate.css'

/**
 * @@@view-state-gate - nothing of an account is drawn before its view state is here (@@@view-state-held): drawn over
 * entries not read, the page would write empty ones over what the person left. An account whose data the app has yet to
 * start again on waits here too.
 */
export function ViewStateGate({ account, children }: { account: string; children: ReactNode }) {
  const { t } = useTranslation('main')
  const { logout } = useAuth()
  const held = useSelect(viewStateCache.changes, () => viewStateCache.holds(account))
  const why = useSelect(viewStateMissing, (missing) => missing?.account === account ? missing.why : null)
  const moving = useSyncExternalStore(accountProcessHome.subscribe, () => accountProcessHome.home()?.moving ?? false)
  const [attempt, setAttempt] = useState(0)
  useLayoutEffect(() => readAccountViewState(account), [account, attempt])
  // The session page's code loads while the read waits, not after it.
  useLayoutEffect(() => { if (platform.kind === 'electron' && platform.capabilities.sessionHost) prewarmEmdashAssets() }, [])

  if (held) return children
  if (!why) return <>
    <FullScreenLoader />
    {moving && <p role="status" className="gg-view-state-moving">{t('shell.accountDataMoving')}</p>}
  </>
  if (why === 'switching') return (
    <div className="gg-view-state-missing" role="status" data-testid="account-switching">
      <LoadingIndicator size="page" ariaLabel={t('shell.accountSwitching')} />
      <p>{t('shell.accountSwitching')}</p>
      <p className="gg-view-state-hint">{t('shell.accountSwitchingHint')}</p>
    </div>
  )
  return (
    <div className="gg-view-state-missing" role="alert" data-testid={why === 'failed' ? 'view-state-failed' : 'account-not-switched'}>
      <p>{t(why === 'failed' ? 'shell.accountDataFailed' : 'shell.accountNotSwitched')}</p>
      {why === 'not-switched' && <p className="gg-view-state-hint">{t('shell.accountNotSwitchedHint')}</p>}
      <div className="gg-view-state-actions">
        <Button onClick={() => setAttempt((n) => n + 1)}>{t('shell.accountDataRetry')}</Button>
        <Button variant="ghost" onClick={() => { void logout() }}>{t(why === 'failed' ? 'shell.accountDataSignOut' : 'shell.accountSwitchSignOut')}</Button>
      </div>
    </div>
  )
}
