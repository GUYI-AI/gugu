import { agentSendOf, replySend, replySource, rowItems, sentMessageId, successfulMessageSend, successfulSessionSend, turnInputs } from '@gugu/session-core/session-record/reply-process';
import { sentAttachmentsOf } from '@gugu/session-core/session-record/sent-attachment';
import { sentFileGroups } from '@gugu/session-core/session-record/sent-file-groups';
import { sendAddressesOf } from '@gugu/session-core/session-record/send-addresses';
import { sentChatMessagesOf } from '@gugu/session-core/session-record/sent-message';
import type { ChatMessage, TranscriptItem, TranscriptTurn } from '@session-chat/model';
import type { MessageItem } from '@gugu/core/shared/types/chat';

/** The chat message one send put there, for the host's MessageBody; nothing when the receipt predates it. */
export function sentMessagesOf(item: TranscriptItem): { sentMessages?: MessageItem[] } {
  const messages = sentChatMessagesOf(item);
  return messages.length ? { sentMessages: messages } : {};
}

/** A group of file sends is one bubble: drawn by MessageBody only when every file in it can be. */
function sentFileMessages(byId: ReadonlyMap<string, MessageItem>, messageIds: readonly string[]): { sentMessages?: MessageItem[] } {
  const messages = messageIds.map(id => byId.get(id));
  return messages.every(Boolean) ? { sentMessages: messages as MessageItem[] } : {};
}

type ReplyOptions = { allDestinations?: boolean };
type FileGroup = ReturnType<typeof sentFileGroups>[number];
type SendCall = Extract<TranscriptItem, { kind: 'mcp-tool-call' }>;
const settledReplies = [new WeakMap<TranscriptTurn, TranscriptTurn>(), new WeakMap<TranscriptTurn, TranscriptTurn>()] as const;

/** History replaces committed turns. Cache by identity to avoid rereading every loaded turn's receipts on rebuild. */
export function withSettledSentReplies(turn: TranscriptTurn, options: ReplyOptions = {}): TranscriptTurn {
  const cache = settledReplies[options.allDestinations ? 1 : 0];
  let projected = cache.get(turn);
  if (!projected) cache.set(turn, projected = withSentReplies(turn, options));
  return projected;
}

function deliveredText(item: SendCall, file: FileGroup | undefined, source: ReturnType<typeof replySource>, allDestinations: boolean) {
  if (file) return { id: file.attachments[0].messageId, text: file.attachments.map(attachment => attachment.name).join('\n') };
  if (allDestinations) return successfulSessionSend(item) ?? successfulMessageSend(item);
  return source ? replySend(item, source) : null;
}

/** Keep delivered replies visible even when the process that sent them is folded. */
export function withSentReplies(turn: TranscriptTurn, { allDestinations = false }: ReplyOptions = {}): TranscriptTurn {
  const source = replySource(turn, undefined, { includeThreads: true });
  const inputs = turnInputs(turn), { items } = inputs;
  const files = sentFileGroups(turn, inputs);
  if (!source && !allDestinations && !files.length) return turn;
  const fileOf = new Map(files.map(group => [group.first, group]));
  const sentById = new Map(files.length ? items.flatMap(item => sentChatMessagesOf(item).map(message => [message.id, message] as const)) : []);
  // Each item's row: a send's bubble goes after the row that holds its call.
  const rowOf = new Map(allDestinations || files.length ? turn.items.flatMap(row => rowItems(row).map(child => [child.id, row] as const)) : []);
  const messages = items.filter(item => item.kind === 'message');
  const texts = new Set(messages.filter(item => item.role === 'assistant').map(item => item.text.trim()));
  const seen = new Set(messages.flatMap(item => [
    ...(/:sent:([^:]+)$/.exec(item.id)?.slice(1) ?? []), ...((item as ChatMessage).sentAttachments?.map(file => file.messageId) ?? []),
  ]));
  const after = new Map<string, TranscriptTurn['items']>();
  const unplaced: TranscriptTurn['items'] = [];

  function project(item: SendCall, send: NonNullable<ReturnType<typeof deliveredText>>, id: string, file: FileGroup | undefined) {
    const to = file?.to ?? (allDestinations ? agentSendOf(item, inputs)?.to : undefined);
    const addresses = sendAddressesOf(item, inputs);
    return { kind: 'message' as const, id: `${item.id}:sent:${id}`, seq: item.seq, role: 'assistant' as const, text: send.text,
      ...(file ? { sentAttachment: file.attachments[0], sentAttachments: file.attachments, ...sentFileMessages(sentById, file.attachments.map(attachment => attachment.messageId)) } : sentMessagesOf(item)),
      ...(item.completedAt !== undefined ? { at: item.completedAt } : {}),
      ...('replyTo' in send && send.replyTo ? { sentReplyTo: send.replyTo } : {}),
      ...('chat' in send && send.chat ? { sentChat: send.chat } : {}),
      ...(item.held ? { held: true as const } : {}), ...(to ? { sentTo: to } : {}), ...(addresses ? { sentAddresses: addresses } : {}) };
  }

  items.forEach(item => {
    if (item.kind !== 'mcp-tool-call' || item.status !== 'done') return;
    const file = fileOf.get(item);
    const send = !file && sentAttachmentsOf(item).length ? null : deliveredText(item, file, source, allDestinations);
    if (!send) return;
    const id = 'id' in send ? send.id : sentMessageId(item), text = send.text.trim();
    // Same words, separate outputs: deduplicating them hid the sent bubble and left only a
    // completion badge in the process row (MBP acceptance, 10-28, sixth turn).
    if (!id || !text || (!allDestinations && texts.has(text)) || seen.has(id)) return;
    seen.add(id);
    const reply = project(item, send, id, file);
    const lastId = (file?.last ?? item).id;
    const parent = allDestinations || file ? rowOf.get(lastId) : undefined;
    if (parent) after.set(parent.id, [...(after.get(parent.id) ?? []), reply]);
    else unplaced.push(reply);
  });
  if (!after.size && !unplaced.length) return turn;
  return { ...turn, items: [...turn.items.flatMap(item => [item, ...(after.get(item.id) ?? [])]), ...unplaced] };
}
