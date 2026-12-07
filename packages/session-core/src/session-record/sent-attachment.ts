import { attachmentKind } from '@gugu/core/shared/ui/attachmentType';
import type { TranscriptItem } from '../acp/models/turns/turn';
import { isGuguServer } from '../acp/models/turns/opened-outputs';
import { sentMessageId } from './reply-process';
import { parseConversationLink } from '@gugu/core/shared/ui/guguLink';
import { sendReceipt, sentAttachmentLink } from './send-receipt';

/** Metadata from a confirmed send or an authorized IM row; never file bytes or a local path to open. */
export type SentAttachment = { messageId: string; name: string; href: string; caption?: string; kind?: 'image' | 'file' };

/** The two names of Gugu's file send: message_send with a file, and message_send_file, its old name (the gugu MCP's before 11-16, the phone runtime's before 12-06). */
const FILE_SEND_TOOLS = new Set(['message_send', 'message_send_file']);

/**
 * The files a successful root Gugu file send put in the conversation, in order: one for `file` / `file_path`, each of
 * `files` (one send; the text is the last one's caption). None for any other call.
 */
export function sentAttachmentsOf(item: TranscriptItem): SentAttachment[] {
  if (item.kind !== 'mcp-tool-call' || item.status !== 'done' || item.parentToolCallId || !isGuguServer(item.server)
    || !FILE_SEND_TOOLS.has(item.tool)) return [];
  const output = sendReceipt(item.rawOutput || item.outputText);
  if (!output || output.delivery === 'owner-native') return [];
  let args: Record<string, unknown> = {};
  try { args = JSON.parse(item.rawInput ?? '{}') as Record<string, unknown>; } catch { /* receipt metadata is sufficient */ }
  const chatId = typeof output.source_link === 'string' ? parseConversationLink(output.source_link)?.chatId : undefined;
  const caption = typeof args.text === 'string' && args.text.trim() ? args.text : typeof args.caption === 'string' && args.caption ? args.caption : undefined;
  const sent = (id: string, name: string, mime: unknown, last: boolean): SentAttachment => ({
    messageId: id, name, kind: attachmentKind({ fileName: name, mimeType: typeof mime === 'string' ? mime : '' }),
    href: sentAttachmentLink(id, chatId), ...(caption && last ? { caption } : {}),
  });
  if (Array.isArray(output.files)) {
    const files = output.files as Record<string, unknown>[];
    return files.flatMap((file, index) => {
      const id = typeof file.message_id === 'string' ? file.message_id.replace(/^msg:/, '') : '';
      const name = typeof file.file_name === 'string' ? file.file_name : '';
      return id && name.trim() ? [sent(id, name, '', index === files.length - 1)] : [];
    });
  }
  const id = sentMessageId(item)?.replace(/^msg:/, '');
  if (!id || (item.tool === 'message_send' && !args.file && !args.file_path)) return [];
  const name = typeof output.file_name === 'string' ? output.file_name : typeof args.file_name === 'string' ? args.file_name
    : typeof args.file_path === 'string' ? args.file_path.split(/[\\/]/).at(-1) : undefined;
  return name?.trim() ? [sent(id, name, output.mime_type ?? output.mime ?? args.mime_type, true)] : [];
}

/** The file a send ended with (its last, which carries the caption), or null: see `sentAttachmentsOf`. */
export function sentAttachmentOf(item: TranscriptItem): SentAttachment | null {
  return sentAttachmentsOf(item).at(-1) ?? null;
}
