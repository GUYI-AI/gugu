import type { MessageItem } from '@gugu/core/shared/types/chat';
import { attachmentEnvelope } from '@gugu/core/shared/ui/attachmentModels';
import { parseConversationLink, parseGroupFileLink } from '@gugu/core/shared/ui/guguLink';
import { serializeWidgetMessage } from '@gugu/core/shared/ui/widgetModels';
import type { TranscriptItem } from '../acp/models/turns/turn';
import { isGuguServer } from '../acp/models/turns/opened-outputs';
import { catalogCall } from '../acp/models/turns/tool-calls';
import { sentMessageReceipt } from './reply-process';
import { sendReceipt } from './send-receipt';

type SentFields = Pick<MessageItem, 'id' | 'chat_id' | 'content' | 'content_type'>
  & Partial<Pick<MessageItem, 'file_item_id' | 'file_blob_id' | 'session_file' | 'is_sticker'>> & { at?: number };

/**
 * One message an agent said to people, in the chat's own message shape, so the task timeline draws it with the chat's
 * MessageBody. The sender is the agent the timeline belongs to (the host knows it); the rest of the row is what a
 * freshly delivered message of someone else looks like.
 */
export function sentChatMessage({ at, ...fields }: SentFields): MessageItem {
  return { sender_user_id: null, to_user_ids: null, seq: 0, reply_to_message_id: null, retracted_at: null,
    created_at: new Date(at ?? 0).toISOString(), is_mine: false, delivered: true, delivery_status: null, ...fields };
}

/** The sends that write a message; `message_send_file` is the file send's old name (the gugu MCP's before 11-16, the
 * phone runtime's before 12-06), in older transcripts. */
const SEND_TOOLS = new Set(['message_send', 'message_send_file', 'widget_send']);

/**
 * The chat messages an agent's successful send put into a chat, rebuilt from that call's arguments and receipt, in
 * order: one, or each file of a `files` send (the text the last one's caption). They are the messages as they were
 * sent: a later retraction or edit is not followed.
 *
 * A receipt from before the chat and file facts existed gives none, and the timeline keeps its older drawing for it.
 */
export function sentChatMessagesOf(item: TranscriptItem): MessageItem[] {
  if (item.kind !== 'mcp-tool-call' || item.status !== 'done' || item.parentToolCallId || !isGuguServer(item.server)) return [];
  // A tool not in the agent's native list is called through catalog_call: the same send, its arguments one level in.
  const viaCatalog = catalogCall(item.tool, item.rawInput);
  const tool = viaCatalog?.tool ?? item.tool;
  if (!SEND_TOOLS.has(tool)) return [];
  const receipt = sendReceipt(item.rawOutput || item.outputText);
  if (receipt?.delivery === 'owner-native') return [];
  let args: Record<string, unknown>;
  try { args = (viaCatalog ? viaCatalog.args : JSON.parse(item.rawInput ?? '')) as Record<string, unknown>; } catch { return []; }
  if (!args || typeof args !== 'object') return [];
  const linked = typeof receipt?.source_link === 'string' ? parseConversationLink(receipt.source_link)?.chatId : undefined;
  const at = item.completedAt ?? item.at;
  const text = typeof args.text === 'string' ? args.text : undefined;
  if (tool === 'message_send' && receipt?.is_sticker !== true && !args.file && !args.file_path && !args.files) {
    // Its receipt is the one-line `sent (id=…, link=…)`, the link naming the chat the server resolved: the chat is only
    // ever that, never the address the agent wrote (a public number or a name). A receipt without the link gives none.
    const sent = sentMessageReceipt(item);
    const id = sent?.id.replace(/^msg:/, '');
    const chatId = sent?.chatId;
    return id && chatId && text?.trim()
      ? [sentChatMessage({ id, chat_id: chatId, content: text, content_type: 'text', at })] : [];
  }
  if (!receipt || typeof receipt.message_id !== 'string' || !linked) return [];
  if (tool === 'widget_send') {
    const { app, view, height, data } = args;
    if (typeof app !== 'string' || typeof view !== 'string' || text === undefined) return [];
    // The widget's identity is the receipt's, as in the message the chat holds (`send_widget` writes it into the body).
    const content = serializeWidgetMessage({ v: 2, text, app, view, ...(typeof receipt.widget_id === 'string' ? { wid: receipt.widget_id } : {}),
      ...(typeof height === 'number' ? { height } : {}), ...(data && typeof data === 'object' && !Array.isArray(data) ? { data: data as Record<string, unknown> } : {}) });
    return [sentChatMessage({ id: receipt.message_id.replace(/^msg:/, ''), chat_id: linked, content, content_type: 'widget', at })];
  }
  const caption = tool === 'message_send' ? text : undefined;
  const files = Array.isArray(receipt.files) ? receipt.files as Record<string, unknown>[] : [receipt];
  const messages = files.flatMap((file, index) => {
    const id = file.message_id, name = file.file_name, size = file.size_bytes, mime = file.mime_type;
    if (typeof id !== 'string' || typeof name !== 'string' || typeof size !== 'number' || typeof mime !== 'string') return [];
    const fileLink = typeof file.file === 'string' ? parseGroupFileLink(file.file) : null;
    return [sentChatMessage({ id: id.replace(/^msg:/, ''), chat_id: linked, at, content_type: 'attachment',
      content: attachmentEnvelope(name, size, mime, index === files.length - 1 ? caption : undefined),
      ...(fileLink ? { file_item_id: fileLink.itemId } : {}), ...(file.is_sticker === true ? { is_sticker: true } : {}),
      ...(typeof file.file_blob_id === 'string' ? { file_blob_id: file.file_blob_id } : {}) })];
  });
  // A send is drawn whole or not at all: a file without its card facts leaves the older drawing for every file.
  return messages.length === files.length ? messages : [];
}
