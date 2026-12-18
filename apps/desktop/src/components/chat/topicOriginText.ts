import type { MessageItem } from '@gugu/core/shared/types/chat'
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'
import { parseVoiceAttachmentContent } from '@gugu/core/shared/ui/voiceAttachmentModels'
import { parseWidgetMessage } from '@gugu/core/shared/ui/widgetModels'
import { composerCardLine } from '@/lib/composerCardCopy'

/** Show original content without mounting active widgets, controls or attachment side effects. */
export function topicOriginText(message: MessageItem, attachmentLabel: string, widgetLabel: string): string {
  const content = message.content ?? ''
  if (message.content_type === 'attachment') return parseVoiceAttachmentContent(content)?.transcript
    || parseAttachmentContent(content, message)?.fileName || attachmentLabel
  if (message.content_type === 'widget') return parseWidgetMessage(content)?.text ?? widgetLabel
  if (message.content_type === 'card') return composerCardLine(content)
  return content
}
