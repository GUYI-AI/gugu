import { dismissNotice, notify, type NoticeSpec } from '../notices'

/** The producer supplies identity, never a title or message-text fingerprint. */
type MessageFailureOwner = readonly [scope: 'im' | 'acp', accountOrHost: string, conversationId: string, messageId: string]
const attempts = new Map<string, object>()

/** One message owns one notice. Starting another attempt does not claim that it has succeeded. */
export function messageFailureNotice(owner: MessageFailureOwner) {
  const key = `message-failure:${JSON.stringify(owner)}`
  return {
    begin() {
      const attempt = {}
      attempts.set(key, attempt)
      const current = () => attempts.get(key) === attempt
      return {
        // A transient notice: a message's failure is closed by its own retry, not kept standing (no onDismiss on those).
        failed(notice: Extract<NoticeSpec, { ongoing?: false }>) {
          if (!current()) return
          const retired = () => { if (current()) attempts.delete(key) }
          notify({ ...notice, key,
            onDismiss: () => { retired(); notice.onDismiss?.() },
            onAutoClose: () => { retired(); notice.onAutoClose?.() },
          })
        },
        succeeded() {
          if (!current()) return false
          attempts.delete(key)
          dismissNotice(key)
          return true
        },
      }
    },
    discard() { attempts.delete(key); dismissNotice(key) },
  }
}

export type MessageFailureAttempt = ReturnType<ReturnType<typeof messageFailureNotice>['begin']>
