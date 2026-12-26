import { i18n } from '@/i18n/runtime'
import { messageForUser } from '@/lib/userFacingError'
import { rendererLogger } from '@/lib/log'
import { safeFailureLine } from '@/session/renderer/features/sessions/gugu-reason'

/** What IndexedDB, where a forward is queued before it goes anywhere, raises when it does not take a write. */
const NOT_STORED = new Set(['UnknownError', 'InvalidStateError', 'TransactionInactiveError', 'DataError', 'DataCloneError'])

/**
 * Why a forward did not happen, as the person is told it: a cause with its own words (offline, a server denial, a used-up
 * allowance, this device not storing it) says those; any other says what to do, its one redacted line under it, so a
 * report of it names the cause. The log gets the error whole.
 */
export function forwardFailureText(error: unknown): string {
  const { name, message, code, stack } = Object(error) as Partial<Error> & { code?: unknown }
  const said = message ?? String(error)
  rendererLogger('chat/forward').error({ name, code, error: said, stack }, 'forward failed')
  const known = messageForUser(error, { fallback: '' })
  if (known) return known
  if (name === 'QuotaExceededError') return i18n.t('forward.storageFull', { ns: 'messaging' })
  // The queue's own words name the rows it refused: its error class has no name of its own.
  if ((error instanceof DOMException && NOT_STORED.has(error.name)) || said.startsWith('Outbox rejected ')) return i18n.t('forward.notSaved', { ns: 'messaging' })
  const failed = i18n.t('forward.failed', { ns: 'messaging' }), line = safeFailureLine(said)
  return !line || line === failed ? failed : `${i18n.t('forward.failedRetry', { ns: 'messaging' })}\n${line}`
}
