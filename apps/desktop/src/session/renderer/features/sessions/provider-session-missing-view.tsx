import { messageForUser, safeErrorDiagnostic } from '@/lib/userFacingError'
import { observer } from 'mobx-react-lite'
import { useState } from 'react'
import { RefreshCw } from '@/lib/icons'
import { sessionRegistry } from '@renderer/features/sessions/stores/session-registry'
import { Button } from '@renderer/lib/ui/button'
import { log } from '@renderer/utils/logger'
import { useSessionMessages } from '@renderer/localization/use-session-messages'

/**
 * spec session-resume:引擎侧没有这条会话时的出路是换一条新的引擎会话(= restart),而不是「新建一条」:
 * 会话 id、标题、在任务里的位置原样保留。❌ 不自动重发任何话。
 * 重来本身失败(连接断、引擎起不来)就如实报出来,❌ 不静默换一条冒充成功。
 */
export const ProviderSessionMissingView = observer(function ProviderSessionMissingView({
  sessionId,
  onRestarted
}: {
  sessionId: string
  /** 重来成功后本地要做的那一步(ACP 面板得重新 bootstrap;pty 由主进程直接重起)。 */
  onRestarted?: () => void
}) {
  const { translate } = useSessionMessages()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const handleRestart = () => {
    if (busy) return
    setBusy(true)
    setError(null)
    void sessionRegistry
      .get(sessionId)
      ?.restartSession(sessionId)
      .then(() => onRestarted?.())
      .catch((e: unknown) => {
        log.error('restart session failed', safeErrorDiagnostic(e))
        setError(messageForUser(e, { fallback: translate('chat.providerSessionMissingTitle') }))
      })
      .finally(() => setBusy(false))
  }

  return (
    <div
      className="flex h-full min-h-0 flex-1 items-center justify-center bg-[var(--chat-bg)] px-6"
      data-provider-session-state="missing"
    >
      <div className="flex max-w-md flex-col items-center gap-2 text-center">
        <RefreshCw className="mb-1 size-5 text-foreground-muted" aria-hidden="true" />
        <h2 className="text-sm font-medium text-foreground">
          {translate('chat.providerSessionMissingTitle')}
        </h2>
        <p className="text-xs leading-5 text-foreground-muted">
          {translate('chat.providerSessionMissingDescription')}
        </p>
        <Button size="sm" className="mt-2 gap-1" disabled={busy} onClick={handleRestart}>
          <RefreshCw className="size-3.5" aria-hidden="true" />
          {translate(
            busy ? 'chat.providerSessionMissingActionBusy' : 'chat.providerSessionMissingAction'
          )}
        </Button>
        {error && <p className="text-foreground-destructive text-xs">{error}</p>}
      </div>
    </div>
  )
})
