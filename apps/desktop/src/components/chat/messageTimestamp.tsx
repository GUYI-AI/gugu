import type { MessageItem } from '@gugu/core/shared/types/chat'
import { MessageStarButton } from './MessageStarButton'
import { fmtMsgTime } from './messageRowTime'

/** On desktop the timestamp keeps the same width before the account's star read and after either menu action; a phone gives the mark room only once starred. */
export function messageTimestamp(message: MessageItem, streaming?: boolean) {
  const text = fmtMsgTime(message.created_at)
  const star = !streaming && !message.retracted_at && message.seq > 0 ? (
    <span className="msg-star-slot" onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}>
      <MessageStarButton message={message} />
    </span>
  ) : null
  return { text, tailText: `"${text}"`, star }
}
