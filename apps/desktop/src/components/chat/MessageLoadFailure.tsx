import { useEffect, useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { requests } from '../../lib/connection/clock'
import { addEntry } from '../../lib/notification-center'
import { FailureLine } from '../failure/FailureLine'

/**
 * #7199 这条线这次没读出来:失败行说读不到,后面是读的那一处拿到的原文,给重试。一行都没有时占满列表(❌ 落成
 * 「开始第一次对话」欢迎页 —— 那是在说「你们从没聊过」);手上已有行(缓存)时只在列表上方压一条,已读到的照常可见。
 */
export function MessageLoadFailure({ error, onRetry, inline }: { error: Error; onRetry: () => Promise<void>; inline: boolean }) {
  const { t } = useTranslation('messaging')
  // While this read stands failed it goes again on the retry clock, and at once when the link is back.
  const retryRef = useRef(onRetry)
  retryRef.current = onRetry
  const key = useId()
  useEffect(() => { requests.failed(key, () => { void retryRef.current().catch(() => undefined) }) }, [key, error])
  useEffect(() => () => { requests.done(key) }, [key])
  // The bell keeps it too, as seen: it is on screen. Each different error once; a retry failing the same way is not news.
  const word = t('chatArea.loadFailedTitle')
  useEffect(() => {
    addEntry({ key: `read:${key}:${error.message}`, kind: 'event', tier: 'error', tone: 'error', at: Date.now(), title: word, detail: error.message, read: true })
  }, [key, error.message, word])
  const line = <FailureLine word={word} raw={error.message}
    action={{ label: t('chatArea.loadFailedRetry'), testId: 'chat-load-retry', run: () => { void onRetry().catch(() => undefined) } }} />
  return <div data-testid="chat-load-failed" data-inline={inline || undefined}
    className={inline ? 'shrink-0 px-4 py-1' : 'flex flex-1 items-center justify-center p-6'}>{line}</div>
}
