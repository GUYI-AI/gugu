import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'
import { widgetMessagePreview } from '@gugu/core/shared/ui/widgetModels'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { DisplayIdentity } from '../../lib/displayIdentity'
import { shownMemberName } from '../../lib/memberFallbackName'
import { quotedContentView } from '../chat/quotedContent'
import { quoteSummary } from '../chat/quoteSummary'

export function linkPillMessageSender(identity?: DisplayIdentity): string | undefined {
  return identity && shownMemberName(identity.display_name, identity.removed_at)
}

export function linkPillMessageName(row: MessageItem, translate: (key: 'linkPill.message', words: { sender: string; words: string }) => string, sender?: string): string {
  const words = quoteSummary(parseAttachmentContent(row.content)?.fileName ?? quotedContentView(widgetMessagePreview(row.content) ?? row.content).text)
  return sender ? translate('linkPill.message', { sender, words }) : words
}
