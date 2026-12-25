import type { ChatCommands } from '@gugu/session-chat-ui';
import type { MessageItem } from '@gugu/core/shared/types/chat';
import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels';
import { sentAttachmentLink } from '@gugu/session-core/session-record/send-receipt';
import { groupFileLink } from '@gugu/core/shared/ui/guguLink';
import { openMessageFile } from '@/lib/messages/followConversationLink';

/** Open a sent file the way the timeline opens it: a chat file by its link, a session file through the session. */
export function openSentFile(meta: ParsedAttachment, message: MessageItem, commands: ChatCommands | undefined): void {
  if (meta.source.kind === 'session-file') {
    commands?.onViewAttachment?.({ attachment: { id: `path:${meta.source.path}`, name: meta.fileName, kind: meta.kind }, itemId: message.id, source: 'user-message' });
    return;
  }
  // A message's file opens from this card, read by whom the card names (a whisper: its agent); ❌ by its link, which reads the
  // message again as the signed-in person, who a whisper did not reach.
  if (meta.source.kind === 'message') { openMessageFile(meta, message, commands?.conversationPage?.()); return; }
  commands?.onOpenLink?.(meta.source.kind === 'item' ? groupFileLink(meta.source.itemId) : sentAttachmentLink(message.id, message.chat_id || undefined));
}
