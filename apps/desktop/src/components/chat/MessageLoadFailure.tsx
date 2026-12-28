import { useEffect, useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useMobileShell } from '../../hooks/useMobileShell'
import { messageForUser } from '../../lib/account/userFacingError'
import { requests } from '../../lib/connection/clock'
import { FailureLine } from '../failure/FailureLine'
import { ReadFailed } from '../ui/ReadFailed'

/**
 * #7199 这条线这次没读出来:失败行说读不到,后面是读的那一处拿到的原文,给重试(手机:见 ui/ReadFailed;断网时原文换成一句网络提示)。一行都没有时占满列表(❌ 落成
 * 「开始第一次对话」欢迎页 —— 那是在说「你们从没聊过」);手上已有行(缓存)时只在列表上方压一条,已读到的照常可见。
 */
export function MessageLoadFailure({ error, onRetry, inline }: { error: Error; onRetry: () => Promise<void>; inline: boolean }) {
  const { t } = useTranslation('messaging')
  const { t: ct } = useTranslation('common')
  const mobile = useMobileShell()
  // While this read stands failed it goes again on the retry clock, and at once when the link is back.
  const retryRef = useRef(onRetry)
  retryRef.current = onRetry
  const key = useId()
  useEffect(() => { requests.failed(key, () => { void retryRef.current().catch(() => undefined) }) }, [key, error])
  useEffect(() => () => { requests.done(key) }, [key])
  const retry = () => onRetry().catch(() => undefined)
  if (mobile) {
    return <div data-testid="chat-load-failed" data-inline={inline || undefined} className={inline ? 'shrink-0' : 'flex flex-1 flex-col'}>
      <ReadFailed kind={inline ? 'stale' : 'page'} message={inline ? ct('staleRead.notLatest') : t('chatArea.loadFailedTitle')}
        reason={messageForUser(error, { fallback: error.message })} onRetry={retry} retryTestId="chat-load-retry" />
    </div>
  }
  const line = <FailureLine word={t('chatArea.loadFailedTitle')} raw={error.message}
    action={{ label: t('chatArea.loadFailedRetry'), testId: 'chat-load-retry', run: () => { void retry() } }} />
  return <div data-testid="chat-load-failed" data-inline={inline || undefined}
    className={inline ? 'shrink-0 px-4 py-1' : 'flex flex-1 items-center justify-center p-6'}>{line}</div>
}
