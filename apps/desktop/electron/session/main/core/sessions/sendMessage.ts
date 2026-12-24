import { and, eq } from 'drizzle-orm';
import { resolveSessionpageSessionIntegration } from '@gugu/session-plugins/agents';
import { db } from '@main/db/client';
import { sessions, messages } from '@main/db/schema';
import { activitySignal } from '../activity/signals';
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { conversationLink, parseConversationLink } from '@gugu/core/shared/ui/guguLink';
import { events } from '@main/lib/events';
import { sessionEvents } from './session-events';
import { sessionLife } from './session-life';
import { sessionDeliveryFailedChannel } from '@shared/core/sessions/sessionEvents';
import type { SessionMessageDelivery } from '@shared/core/sessions/sessions';
import { queueNativeInput, type NativePublicationContext } from './native-publication-journal';
import { nativePersonalInputContext } from './native-publication-host';
import type { SessionKey } from './types';

interface SendSessionMessageParams {
  projectId: string;
  sessionId: string;
  clientMessageId: string;
  text: string;
  /** Original task-page payload, before provider-specific file text is prepared. */
  sourceInput?: { text: string; attachments?: SessionMessageDelivery['attachments']; annotations?: SessionMessageDelivery['annotations'] };
  kind?: 'ordinary' | 'session-direct';
  /** session-direct only: the sender's `delivery: 'queue'` / `key` (ACP targets; callers refuse terminals first). */
  delivery?: SessionMessageDelivery;
  /** Local admission lifetime; never persisted or sent to the provider. */
  signal?: AbortSignal;
  /** Captured by the admission wrapper, never accepted from renderer input. */
  personalPublication?: NativePublicationContext;
  /** Trusted host check only; never serialized. Re-run at the actual router/custody boundary. */
  beforeAdmission?: () => void;
}

type SendSessionMessageResult = {
  id: string;
  status: 'queued' | 'accepted' | 'outcome-unknown' | 'delivered';
};

/**
 * session-direct is a synchronous local handoff. A target blocked by platform recovery is left as one
 * durable pending row for the common inbox reader. A cold target is woken by the router the same way the
 * inbox wakes it (#6546); only a target that could not be woken or admitted is a caller-visible failure,
 * carrying the reason.
 */
export class SessionDirectDeliveryError extends Error {
  readonly code = 'SESSION_DIRECT_NOT_LIVE';
  readonly sessionId: string;

  constructor(sessionId: string, reason = 'target session is not live') {
    super(`[SESSION_DIRECT_NOT_LIVE] ${reason}: ${sessionId}`);
    this.name = 'SessionDirectDeliveryError';
    this.sessionId = sessionId;
  }
}

/** A message row's receipt, for a message that went out outside session-life (a provider's native startup prompt). */
type MessageReceiptState = 'queued' | 'dispatching' | 'accepted' | 'failed' | 'outcome-unknown';

function messageMetadata(
  kind: SendSessionMessageParams['kind'],
  state: MessageReceiptState,
  nativeReceiptId?: string,
  sourceInput?: SendSessionMessageParams['sourceInput'],
): string {
  return JSON.stringify({
    kind: kind === 'session-direct' ? 'session-direct' : 'ordinary-message',
    state,
    ...(nativeReceiptId ? { nativeReceiptId } : {}),
    ...(sourceInput ? { sourceInput } : {}),
  });
}

function parseMessageMetadata(raw: string | null): {
  kind: string;
  state: MessageReceiptState;
  nativeReceiptId?: string;
  sourceInput?: SendSessionMessageParams['sourceInput'];
} | null {
  if (!raw) return null;
  // 认不得就回 null，由调用方各自决定 —— 投递路径当场抛，启动认领
  // 只跳过这一条并记一条 warn。❌ 让 JSON.parse 直接把异常抛到启动事务外面：一条坏行会把整个
  // 会话页的启动带走，而这是数据问题、不是代码问题。
  let value: { kind?: unknown; state?: unknown; nativeReceiptId?: unknown };
  try {
    value = JSON.parse(raw) as { kind?: unknown; state?: unknown; nativeReceiptId?: unknown };
  } catch {
    return null;
  }
  if (
    typeof value.kind !== 'string'
    || !['queued', 'dispatching', 'accepted', 'failed', 'outcome-unknown'].includes(String(value.state))
    || (value.nativeReceiptId !== undefined && typeof value.nativeReceiptId !== 'string')
  ) return null;
  return value as { kind: string; state: MessageReceiptState; nativeReceiptId?: string; sourceInput?: SendSessionMessageParams['sourceInput'] };
}

type AcceptedMessageReceipt = {
  id: string;
  sessionId: string;
  content: string;
  sender: string;
  metadata: string | null;
};

function readSessionRow(store: Pick<typeof db, 'select'>, params: SessionKey) {
  const [row] = store
    .select()
    .from(sessions)
    .where(and(
      eq(sessions.id, params.sessionId),
      eq(sessions.projectId, params.projectId),
    ))
    .limit(1)
    .all();
  return row;
}

export function readAcceptedMessage(messageId: string): AcceptedMessageReceipt | undefined {
  return readMessageReceipt(db, messageId);
}

function readMessageReceipt(store: Pick<typeof db, 'select'>, messageId: string): AcceptedMessageReceipt | undefined {
  return store
    .select({
      id: messages.id,
      sessionId: messages.sessionId,
      content: messages.content,
      sender: messages.sender,
      metadata: messages.metadata,
    })
    .from(messages)
    .where(eq(messages.id, messageId))
    .limit(1)
    .all()
    .find((receipt) => receipt.id === messageId);
}

function persistFailedMessage(
  params: SessionKey,
  pending: { id: string; text: string; kind?: SendSessionMessageParams['kind'] },
  error: unknown,
): void {
  const message = error instanceof Error ? error.message : String(error);
  const existing = readMessageReceipt(db, pending.id);
  if (!existing) {
    db.insert(messages).values({
      id: pending.id,
      sessionId: params.sessionId,
      content: pending.text,
      sender: 'user',
      metadata: messageMetadata(pending.kind, 'failed'),
    }).run();
  } else {
    db.update(messages)
      .set({ metadata: messageMetadata(pending.kind, 'failed', undefined, parseMessageMetadata(existing.metadata)?.sourceInput) })
      .where(eq(messages.id, pending.id))
      .run();
  }
  events.emit(sessionDeliveryFailedChannel, {
    sessionId: params.sessionId,
    projectId: params.projectId,
    messageId: pending.id,
    message,
  });
}

/** Record a successfully injected direct message in the recipient timeline. */
function persistDeliveredSessionDirect(
  params: Pick<SendSessionMessageParams, 'sessionId' | 'sourceInput' | 'personalPublication'>,
  message: { id: string; text: string },
  nativeReceiptId?: string,
): void {
  db.transaction((tx) => {
    tx.insert(messages).values({
      id: message.id,
      sessionId: params.sessionId,
      content: message.text,
      sender: 'user',
      timestamp: new Date().toISOString().replace('T', ' ').replace('Z', ''),
      metadata: messageMetadata('session-direct', 'accepted', nativeReceiptId, params.sourceInput),
    }).run();
    if (params.personalPublication) queueNativeInput(params.personalPublication, params.sessionId, message.id, new Date().toISOString(), tx);
  });
  sessionDirectAccepted(params.sessionId, message);
}

/** A session-direct message its recipient accepted: the delivery activity and whoever waits for it hear of it. */
export function sessionDirectAccepted(sessionId: string, message: { id: string; text: string }): void {
  recordDeliveryActivity(sessionId, message);
  sessionEvents._emit('session:message-accepted', sessionId);
}

function recordDeliveryActivity(sessionId: string, message: { id: string; text: string }): void {
  const facts = readDeliveryEnvelope(message.text)?.segments[0]?.facts;
  const source = facts?.sourceLink ? parseConversationLink(facts.sourceLink) : null;
  activitySignal({ event_id: `session.message_delivered:${message.id}`, kind: 'session.message_delivered',
    session_id: sessionId, object_id: message.id, occurred_at: Date.now(),
    ...(facts?.fromId?.startsWith('session:') ? { related_session_id: facts.fromId.slice('session:'.length) } : {}),
    ...(source ? { source_ref: conversationLink(source.chatId, source.messageId) } : {}) });
}

/** Record a startup prompt that was delivered by the provider's native spawn transport. */
export function recordDeliveredSessionDirectMessage(
  params: { sessionId: string },
  message: { id: string; text: string },
): void {
  persistDeliveredSessionDirect(params, message);
}

/** Record a provider-owned startup prompt that was admitted to the conversation but failed its turn receipt. */
export function recordFailedSessionDirectMessage(
  params: SessionKey,
  message: { id: string; text: string },
  error: unknown,
): void {
  persistFailedMessage(params, { ...message, kind: 'session-direct' }, error);
}

/** Every session's messages queue in session-life; the personal-input journal is written with the queued row. */
function enqueueIntoLife(params: SendSessionMessageParams): SendSessionMessageResult {
  const row = readSessionRow(db, params);
  if (!row) throw new Error('session not found');
  // A terminal harness that declares no message transport takes no input: refused before a row exists.
  if (row.runtime === 'pty' && row.provider && resolveSessionpageSessionIntegration(row.provider, 'tui').messageTransport === 'none') {
    throw new Error(`session ${params.sessionId} does not declare a session message transport`);
  }
  const receipt = sessionLife().enqueue({
    sessionId: params.sessionId, messageId: params.clientMessageId, text: params.text,
    kind: params.kind === 'session-direct' ? 'session-direct' : 'ordinary',
    ...(params.delivery ? { delivery: params.delivery } : {}),
    ...(params.personalPublication ? { personalPublication: params.personalPublication } : {}),
  });
  switch (receipt.state) {
    case 'queued': case 'dispatching': return { id: params.clientMessageId, status: 'queued' };
    case 'accepted': return { id: params.clientMessageId, status: 'delivered' };
    case 'unknown': return { id: params.clientMessageId, status: 'outcome-unknown' };
    case 'failed': throw new SessionDirectDeliveryError(params.sessionId, `message ${params.clientMessageId} already failed`);
  }
}

export async function sendMessage(params: SendSessionMessageParams): Promise<SendSessionMessageResult> {
  params.beforeAdmission?.();
  params.signal?.throwIfAborted();
  const personalPublication = await nativePersonalInputContext(params);
  params = { ...params, personalPublication: personalPublication ?? undefined };
  params.signal?.throwIfAborted();
  return enqueueIntoLife(params);
}
