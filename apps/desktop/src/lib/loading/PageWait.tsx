import { useTranslation } from 'react-i18next'
import { useSelect } from '../selectStore'
import { LoadingIndicator } from './LoadingIndicator'
import { pageWaitHolders } from './pageWaitHold'
import './PageWait.css'

/** The one mark of a whole-window wait (@@@one-page-wait). */
export function PageWait() {
  const { t } = useTranslation('main')
  const shown = useSelect(pageWaitHolders, (holders) => holders > 0)
  if (!shown) return null
  return (
    <div className="gg-page-wait gg-window-layer">
      <LoadingIndicator size="page" ariaLabel={t('shell.loading')} />
    </div>
  )
}
