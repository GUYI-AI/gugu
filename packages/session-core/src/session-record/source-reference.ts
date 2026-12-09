import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { parseMessageQuoteLink } from '@gugu/core/shared/ui/messageQuote';
import { messageReferenceId } from '../acp/models/turns/message-reference';
import type { TranscriptTurn } from '../acp/models/turns/turn';
import { withSentReplies } from './sent-replies';

export function sourceQuery(reference: string, sessionId?: string): { keys: string[]; unique: boolean } | null {
  const source = parseMessageQuoteLink(reference);
  if (source?.kind === 'session') {
    return source.sessionId === sessionId ? { keys: ['native:' + source.itemId], unique: true } : null;
  }
  const raw = source?.kind === 'chat' ? 'msg:' + source.messageId : reference;
  return { keys: ['item:' + raw, 'chat:' + raw.replace(/^msg:/, '')], unique: false };
}

const sourceKeys = new WeakMap<TranscriptTurn, ReadonlyMap<string, readonly string[]>>();

/** The exact identities a transcript row accepts, including the rows projected from successful sends. */
export function messageSources(turn: TranscriptTurn): ReadonlyMap<string, readonly string[]> {
  const cached = sourceKeys.get(turn);
  if (cached) return cached;
  const sources = new Map<string, string[]>();
  function add(key: string, id: string) {
    const held = sources.get(key);
    if (!held) sources.set(key, [id]);
    else if (!held.includes(id)) held.push(id);
  }
  for (const item of withSentReplies(turn, { allDestinations: true }).items) {
    if (item.kind !== 'message') continue;
    add('item:' + item.id, item.id);
    const native = messageReferenceId(turn, item.id);
    if (native) add('native:' + native, item.id);
    const sent = /:sent:([^:]+)$/.exec(item.id)?.[1];
    if (sent) add('chat:' + sent, item.id);
    for (const segment of readDeliveryEnvelope(item.text)?.segments ?? []) {
      const id = segment.facts?.messageId?.replace(/^msg:/, '');
      if (id) add('chat:' + id, item.id);
    }
  }
  sourceKeys.set(turn, sources);
  return sources;
}

export function resolveConversationMessageReference(turns: readonly TranscriptTurn[], reference: string, sessionId?: string): string | null {
  const query = sourceQuery(reference, sessionId);
  if (!query) return null;
  let found: string | null = null;
  for (const turn of turns) {
    const sources = messageSources(turn);
    for (const key of query.keys) {
      const matches = sources.get(key);
      if (!matches?.length) continue;
      if (!query.unique) return matches[0]!;
      if (found !== null || matches.length !== 1) return null;
      found = matches[0]!;
    }
  }
  return found;
}
