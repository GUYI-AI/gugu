import { agentSendOf, replyItems, replySend, replySource, sentMessageId, successfulMessageSend, successfulSessionSend } from '@gugu/session-core/session-record/reply-process';
import { sentAttachmentOf } from '@gugu/session-core/session-record/sent-attachment';
import { sentFileGroups } from '@gugu/session-core/session-record/sent-file-groups';
import { sendAddressesOf } from '@gugu/session-core/session-record/send-addresses';
import { sentMessageOf } from '@gugu/session-core/session-record/sent-message';
import type { TranscriptItem, TranscriptTurn } from '@session-chat/model';
import type { MessageItem } from '@gugu/core/shared/types/chat';

/** The chat message one send put there, for the host's MessageBody; nothing when the receipt predates it. */
export function sentMessagesOf(item: TranscriptItem): { sentMessages?: MessageItem[] } {
  const message = sentMessageOf(item);
  return message ? { sentMessages: [message] } : {};
}

/** A group of file sends is one bubble: drawn by MessageBody only when every file in it can be. */
function sentFileMessages(items: readonly TranscriptItem[], messageIds: readonly string[]): { sentMessages?: MessageItem[] } {
  const byId = new Map(items.flatMap(item => { const message = sentMessageOf(item); return message ? [[message.id, message] as const] : []; }));
  const messages = messageIds.map(id => byId.get(id));
  return messages.every(Boolean) ? { sentMessages: messages as MessageItem[] } : {};
}

type ReplyOptions = { allDestinations?: boolean };

const settledReplies = [new WeakMap<TranscriptTurn, TranscriptTurn>(), new WeakMap<TranscriptTurn, TranscriptTurn>()] as const;

/**
 * `withSentReplies` for a turn that will not change again. A committed turn is replaced, never edited, so its
 * projection is worked out once per turn object: a rebuild of a long transcript reads every send receipt of every
 * loaded turn otherwise, each time a page lands.
 */
export function withSettledSentReplies(turn: TranscriptTurn, options: ReplyOptions = {}): TranscriptTurn {
  const cache = settledReplies[options.allDestinations ? 1 : 0];
  let projected = cache.get(turn);
  if (!projected) cache.set(turn, projected = withSentReplies(turn, options));
  return projected;
}

function existingReplies(items: readonly TranscriptItem[]) {
  const texts = new Set(items.filter(item => item.kind === 'message' && item.role === 'assistant').map(item => item.kind === 'message' ? item.text.trim() : ''));
  const seen = new Set(items.flatMap(item => item.kind === 'message' ? [
    ...(/:sent:([^:]+)$/.exec(item.id)?.slice(1) ?? []), ...((item as import('@session-chat/model').ChatMessage).sentAttachments?.map(file => file.messageId) ?? []),
  ] : []));
  return { texts, seen };
}

type McpTranscriptItem = Extract<TranscriptItem, { kind: 'mcp-tool-call' }>;

function sentReplyCandidate(item: McpTranscriptItem, files: ReturnType<typeof sentFileGroups>, source: ReturnType<typeof replySource>, options: ReplyOptions) {
  const fileGroup = files.find(group => group.first === item);
  const attachment = fileGroup?.attachments[0];
  if (!fileGroup && sentAttachmentOf(item)) return null;
  const session = options.allDestinations ? successfulSessionSend(item) : null;
  const send = attachment ? { id: attachment.messageId, text: fileGroup!.attachments.map(file => file.name).join('\n') } : session ?? (options.allDestinations ? successfulMessageSend(item) : source ? replySend(item, source) : null);
  const id = send && 'id' in send ? send.id : sentMessageId(item);
  return send && id ? { send, id, fileGroup, attachment } : null;
}

function projectSentReply(item: McpTranscriptItem, candidate: NonNullable<ReturnType<typeof sentReplyCandidate>>, items: readonly TranscriptItem[], turn: TranscriptTurn, options: ReplyOptions) {
  const { send, id, fileGroup, attachment } = candidate;
  const replyTo = 'replyTo' in send ? send.replyTo : undefined;
  const chat = 'chat' in send ? send.chat : undefined;
  const reply = { kind: 'message' as const, id: `${item.id}:sent:${id}`, seq: item.seq, role: 'assistant' as const, text: send.text, ...(attachment ? { sentAttachment: attachment, sentAttachments: fileGroup!.attachments } : {}),
    ...(fileGroup ? sentFileMessages(items, fileGroup.attachments.map(file => file.messageId)) : sentMessagesOf(item)),
    ...(item.completedAt !== undefined ? { at: item.completedAt } : {}),
    ...(replyTo ? { sentReplyTo: replyTo } : {}), ...(chat ? { sentChat: chat } : {}),
    // A send its page held back (transport-trim `folded-form`): the bubble says so too, so that showing it reads the turn again.
    ...(item.held ? { held: true as const } : {}) };
  // 对话布局:气泡下面常驻一小段「发到 群名」(管家 10-28),去向与会话页那一行同一个读法。
  const to = fileGroup?.to ?? (options.allDestinations ? agentSendOf(item, turn)?.to : undefined);
  if (to) Object.assign(reply, { sentTo: to });
  const addresses = sendAddressesOf(item, turn);
  if (addresses) Object.assign(reply, { sentAddresses: addresses });
  return reply;
}

function positionSentReply(turn: TranscriptTurn, last: TranscriptItem, reply: TranscriptItem, after: Map<string, TranscriptTurn['items']>) {
  const container = turn.items.find(parent => parent.id === last.id || (parent.kind === 'tool-group' && replyItems({ ...turn, items: [parent] }).some(child => child.id === last.id)));
  if (container) after.set(container.id, [...(after.get(container.id) ?? []), reply]);
}

/** Keep successfully delivered replies readable when their tool process is folded. */
export function withSentReplies(turn: TranscriptTurn, options: ReplyOptions = {}): TranscriptTurn {
  const source = replySource(turn, undefined, { includeThreads: true });
  const files = sentFileGroups(turn);
  if (!source && !options.allDestinations && !files.length) return turn;
  const items = replyItems(turn);
  const { texts, seen } = existingReplies(items);
  const replies: TranscriptTurn['items'] = [];
  const after = new Map<string, TranscriptTurn['items']>();
  for (const item of items) {
    if (item.kind !== 'mcp-tool-call' || item.status !== 'done') continue;
    const candidate = sentReplyCandidate(item, files, source, options);
    if (!candidate) continue;
    const { send, id, fileGroup } = candidate;
    // 对话布局(allDestinations):发到群里的那一句和这一轮最后说的话撞了字也是两条输出,❌ 当成同一条丢掉 ——
    // 丢了它就既不是气泡、又在过程里画成一张「Claude 1 · 完成」(MBP 验收 10-28 第六轮)。
    if (!send.text.trim() || (!options.allDestinations && texts.has(send.text.trim())) || seen.has(id)) continue;
    seen.add(id);
    const reply = projectSentReply(item, candidate, items, turn, options);
    replies.push(reply);
    if (options.allDestinations || fileGroup) {
      positionSentReply(turn, fileGroup?.last ?? item, reply, after);
    }
  }
  if (!replies.length) return turn;
  // Direct output remains a separate message after transport sends, including files.
  // Silence markers are hidden by the shared message segmenter, not by send history.
  const positioned = new Set([...after.values()].flat());
  return { ...turn, items: [...turn.items.flatMap(item => [item, ...(after.get(item.id) ?? [])]), ...replies.filter(reply => !positioned.has(reply))] };
}
