import type { MessageItem } from '@gugu/core/shared/types/chat'
import { fluentEmojiAsset } from '@gugu/session-chat-ui/fluent-emoji-assets'

// Check the whole settled raw message, never rendered or normalized Markdown runs.
export function standaloneMessageEmoji(message: Pick<MessageItem, 'content_type' | 'content'>, streaming = false) {
  if (message.content_type !== 'text' || streaming) return
  const unicode = message.content
  if (!unicode) return
  const asset = fluentEmojiAsset(unicode)
  return asset && { unicode, asset }
}
