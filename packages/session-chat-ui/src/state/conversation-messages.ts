import { safeDeliveredBody } from './delivery-presentation';
import { readDeliveryEnvelope, type DeliveryReadFacts } from '@gugu/core/local/agent/deliveryEnvelope';
import { parseConversationLink } from '@gugu/core/shared/ui/guguLink';
import { parseMessageQuoteLink, readMessageQuote } from '@gugu/core/shared/ui/messageQuote';
import { messageReferenceId } from '@gugu/session-core/acp/client';
import type { ChatMessage, TranscriptTurn } from '@session-chat/model';
import { withSentReplies } from './sent-replies';
import { conversationQuoteText } from './conversation-quote-text';

/** Match identities only; identical words in another message are never an anchor. */
export function resolveConversationMessageReference(turns: readonly TranscriptTurn[], reference: string, sessionId?: string): string | null {
  const source = parseMessageQuoteLink(reference);
  if (source?.kind === 'session' && source.sessionId !== sessionId) return null;
  reference = source?.kind === 'session' ? source.itemId : source?.kind === 'chat' ? `msg:${source.messageId}` : reference;
  const id = reference.replace(/^msg:/, '');
  const nativeMatches: string[] = [];
  for (const turn of turns) for (const item of withSentReplies(turn, { allDestinations: true }).items) {
    if (item.kind !== 'message') continue;
    if (source?.kind === 'session') {
      if (messageReferenceId(turn, item.id) === reference) nativeMatches.push(item.id);
      continue;
    }
    if (item.id === reference || /:sent:([^:]+)$/.exec(item.id)?.[1] === id) return item.id;
    if (readDeliveryEnvelope(item.text)?.segments.some(segment => segment.facts?.messageId?.replace(/^msg:/, '') === id)) return item.id;
  }
  return nativeMatches.length === 1 ? nativeMatches[0]! : null;
}

/** 被引用那条在群里说的 ⇒ 那个群的对话 id(人读群名用);私聊没有。 */
function groupOf(facts: DeliveryReadFacts | null | undefined): string | undefined {
  return facts?.chatKind === 'group' && facts.sourceLink ? parseConversationLink(facts.sourceLink)?.chatId : undefined;
}

type Quoted = { item: ChatMessage; text: string; from?: string; fromId?: string; self?: boolean; chatId?: string; sentChat?: string };

function conversationFacts(turn: TranscriptTurn) {
  const groups = new Map<string, string>(), messages = new Map<string, Quoted>(), quotes = new Set<string>();
  for (const item of turn.items) {
    if (item.kind !== 'message') continue;
    const data = item as ChatMessage;
    const envelope = readDeliveryEnvelope(item.text);
    const first = envelope?.segments[0]?.facts;
    const quote = first?.replyTo?.messageId.replace(/^msg:/, '') ?? data.sentReplyTo;
    if (quote) quotes.add(quote);
    messages.set(item.id, { item: data, text: envelope ? envelope.segments.map(segment => safeDeliveredBody(segment.body)).join('\n\n') : data.text, from: first?.from ?? undefined, fromId: first?.fromId ?? undefined, self: data.role === 'assistant' || undefined, chatId: groupOf(first) });
    for (const { facts, body } of envelope?.segments ?? []) {
      const chatId = groupOf(facts);
      if (chatId) {
        groups.set(chatId, chatId);
        if (facts?.chat) groups.set(facts.chat, chatId);
      }
      const canonical = facts?.messageId?.replace(/^msg:/, '');
      if (canonical) messages.set(canonical, { item: data, text: safeDeliveredBody(body), from: facts?.from ?? undefined, fromId: facts?.fromId ?? undefined, chatId });
    }
    const sentId = /:sent:([^:]+)$/.exec(item.id)?.[1];
    if (sentId) messages.set(sentId, { item: data, text: data.text, self: true, sentChat: data.sentChat });
  }
  return { groups, messages, quotes };
}
type TurnProjection = { facts: ReturnType<typeof conversationFacts>; dependencies?: readonly unknown[]; result?: TranscriptTurn };
export type ConversationProjectionCache = WeakMap<TranscriptTurn, TurnProjection>;

/**
 * View-only reply anchors; persisted messages and delivery envelopes stay untouched.
 * Only explicit anchors are quoted: a native quote link, a delivery's `reply_to`, or the `reply_to_message_id` the agent passed
 * to message_send (`sentReplyTo`). ❌ Falling back to "the input before it" — a direct output has no
 * reply target, and a guessed one reads as a reply to someone else (owner 10-28 新管家截图).
 */
export function conversationMessages(turns: readonly TranscriptTurn[], cache?: ConversationProjectionCache): TranscriptTurn[] {
  // 群号 / 对话 id → 对话 id,只收这段记录里见过的群投递:agent 自己发出去的那条只知道它填的 chat_id,
  // 认得出是个群才写群名;❌ 认不出就按群猜(私聊的 chat_id 也长这样)。
  const groups = new Map<string, string>(), messages = new Map<string, Quoted>();
  const entries = turns.map(turn => {
    let entry = cache?.get(turn);
    if (!entry) {
      entry = { facts: conversationFacts(turn) };
      cache?.set(turn, entry);
    }
    for (const [id, group] of entry.facts.groups) groups.set(id, group);
    for (const [id, source] of entry.facts.messages) messages.set(id, source);
    return entry;
  });
  return turns.map((turn, index) => {
    const entry = entries[index];
    const dependencies: unknown[] = [];
    for (const id of entry.facts.quotes) {
      const source = messages.get(id);
      dependencies.push(source, source?.sentChat && groups.get(source.sentChat));
    }
    if (entry.result && dependencies.every((value, i) => Object.is(value, entry.dependencies![i]))) return entry.result;
    entry.dependencies = dependencies;
    return entry.result = { ...turn, items: turn.items.map(item => project(item, turn)) };
  });

  function project(item: TranscriptTurn['items'][number], turn: TranscriptTurn): TranscriptTurn['items'][number] & Pick<ChatMessage, 'conversationReply'> {
    if (item.kind !== 'message') return item;
    const data = { ...item, sourceItemId: messageReferenceId(turn, item.id) };
    const native = readMessageQuote(data.text);
    // Numbered selections share the transcript's existing multi-source citation layout and click targets.
    if (native?.selections) return { ...data, text: native.body, annotations: [
      ...native.selections.map(({ source, excerpt, sender, link }, i) => ({
        number: i + 1, target: sender || link, comment: '', promptText: excerpt,
        source: { ...source, excerpt: `${i + 1}. ${conversationQuoteText(excerpt)}` },
      })),
      ...data.annotations ?? [],
    ] };
    if (native) return { ...data, text: native.body, conversationReply: {
      itemId: native.link, text: conversationQuoteText(native.excerpt), ...(native.sender ? { from: native.sender } : {}), unloaded: true,
    } };
    const reply = readDeliveryEnvelope(item.text)?.segments[0]?.facts?.replyTo;
    const quoted = reply?.messageId.replace(/^msg:/, '') ?? (item as ChatMessage).sentReplyTo;
    if (!quoted) return data;
    const original = messages.get(quoted);
    if (!original) return { ...data, conversationReply: { itemId: quoted, messageId: quoted, text: reply?.preview ?? '', unloaded: true,
      ...(reply?.from ? { from: reply.from } : {}), ...(reply?.fromId ? { fromId: reply.fromId } : {}) } };
    // A delivered message later in the transcript can identify the destination of an earlier send.
    const chatId = original.sentChat ? groups.get(original.sentChat) : original.chatId;
    return { ...data, conversationReply: { itemId: original.item.id, messageId: quoted, text: conversationQuoteText(original.text), ...(original.from ? { from: original.from } : {}),
      ...(original.fromId ? { fromId: original.fromId } : {}), ...(original.self ? { self: true } : {}), ...(chatId ? { chatId } : {}) } };
  }
}
