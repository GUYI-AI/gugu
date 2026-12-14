import type { MessageItem } from '@gugu/core/shared/types/chat'
import { reportHandledError } from '../diagnostics/errorSummaryReporting'
import { rendererLogger } from '../log'

const log = rendererLogger('messages')
const reported = new Set<string>()

/**
 * A message whose row could not be read is reported once per reason when it is shown: the main log gets its id,
 * place and reason, and the consented error summary counts it at its reader (no id or text leaves the machine).
 */
export function reportUnreadableMessage(message: Pick<MessageItem, 'id' | 'chat_id' | 'seq' | 'unreadable'>): void {
  if (!message.unreadable) return
  const key = `${message.id}\n${message.unreadable}`
  if (reported.has(key)) return
  reported.add(key)
  log.error({ messageId: message.id, chatId: message.chat_id, seq: message.seq, reason: message.unreadable }, 'message row unreadable')
  reportHandledError(new Error(message.unreadable), 'message.read')
}
