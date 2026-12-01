import { agentReceiptNote } from '@gugu/core/shared/agentReceiptNote';
import { SessionArchivedError } from '@gugu/core/shared/sessionArchival';
import { withSessionAttachments } from '@gugu/core/cloud/sessionAttachments';
import { sessionDirectMessageId } from '../session-direct-identity';
import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { sessionLife } from '../session-life';
import { encodeTypedId } from '@gugu/core/shared/typedId.mjs';
import {
  SESSION_MESSAGE_REPLY_TO,
  SESSION_MESSAGE_THEN,
} from '@gugu/core/local/agent/deliveryEnvelope';
import { sessionpageAcceptsInboundMessages } from '@gugu/session-plugins/agents';
import type { SessionMessageDelivery } from '@shared/core/sessions/sessions';
import { flushDeferredMessages, sessionIsWorking, storeDeferredMessage } from '../session-deferred-messages';
import {
  readAcceptedMessage,
  sendMessage,
  SessionDirectDeliveryError,
} from '../sendMessage';
import type { DeliveryEnvelope, SessionAction, SessionRow } from './types';
import { allSessionRows, resolveSessionRow, sessionStatus, transportOf } from './rows';
import { rememberActivitySource, withActivitySource } from './activity-link';

// session_* 工具够得着这台机器上的任一会话,不看是谁 spawn 的。
// 只拒两件:给自己发消息,以及停掉/归档自己(调用方的进程会先于回执结束)。
export function assertMessageableTarget(
  rows: SessionRow[],
  callerSessionId: string | null,
  target: SessionRow,
): SessionRow {
  if (target.id === callerSessionId) throw new Error('session cannot message itself');
  if (target.archivedAt) throw new SessionArchivedError();
  // 发起方在别的机器上(null)时它当然不在本机的行里;本机发起方消失了才是错。
  if (callerSessionId !== null && !rows.some((row) => row.id === callerSessionId)) {
    throw new Error('current session no longer exists');
  }
  // #4670 —— 「这条腿收不进消息」是这一格的**静态事实**,不是 live 与否。
  // 所以它和其它地址错误一样在**任何副作用之前**响亮失败(spec delivery-routing:全部目标一次性解析),
  // ❌ 不留到注入口才发现 —— 那会让调用方以为"发出去了、只是对方没在线"。
  // provider 为空 = 这条轴在这一行上**不可评估**(不是"收得进")。它会在下游 `sendMessage` 解析
  // integration 时照常响亮失败,❌ 不在这里编一个答案。
  if (
    target.provider
    && !sessionpageAcceptsInboundMessages(target.provider, target.runtime === 'acp' ? 'acp' : 'tui')
  ) {
    throw new Error(
      `session ${target.id} cannot receive messages: its ${target.provider} ${target.runtime === 'acp' ? 'chat UI' : 'terminal'} `
      + 'leg declares no inbound channel (it can still send). Reach this agent on a leg that declares one, '
      + 'or ask it to message you.',
    );
  }
  return target;
}

/** Per-recipient verdict for the unified `session_message` — the graph-addressed (`session:`) leg. */
export type SessionDirectRecipientResult = {
  /** Typed recipient address, exactly as the caller may reuse it. */
  to: string;
  /**
   * `deferred`: kept, to be sent when the target next starts working (delivery "defer").
   * `queued`: durably in the target's queue (its session takes it when it runs); it is not resent, so do not resend it.
   */
  status: 'delivered' | 'queued' | 'deferred' | 'failed';
  recipient_note?: string;
  message_id?: string;
  error?: { code: string; message: string };
};

/** What the sender asked for: `queue` (read by the ACP adapter) or `defer` (kept until the target starts working). */
type MessagePlan =
  | { queue: SessionMessageDelivery }
  | { defer: { key?: string } }
  | null;

/**
 * The sender's `delivery` / `key`. The key is scoped to its sender (`keyScope`: the sending session, or the App), so
 * one sender's key never replaces another's message.
 */
function messagePlan(
  action: Extract<SessionAction, { action: 'message' }>,
  keyScope: string,
): MessagePlan {
  if (action.delivery !== undefined && action.delivery !== 'queue' && action.delivery !== 'defer') {
    throw new Error(`delivery must be "queue" or "defer" (got ${JSON.stringify(action.delivery)})`);
  }
  if (action.key !== undefined && (typeof action.key !== 'string' || !action.key)) throw new Error('key must be a non-empty string');
  if (action.key !== undefined && action.delivery === undefined) {
    throw new Error('key replaces a message that is still waiting, so it needs { queue: true } or { defer: true }');
  }
  const key = action.key ? `${keyScope}:${action.key}` : undefined;
  if (action.delivery === 'queue') return { queue: { queue: true, ...(key ? { coalesceKey: key } : {}) } };
  if (action.delivery === 'defer') return { defer: key ? { key } : {} };
  return null;
}

/**
 * Everything a message is refused for before anything is sent.
 * 全部目标在任何副作用前一次性解析(spec delivery-routing):地址错误在第一次注入前就响亮失败,不给「一半已投、
 * 一半被拒」留形状。live 与否不是地址错误,逐收件人在注入时独立判。排队靠会话机的队列;终端会话的输入直接进引擎,
 * 咕咕扣不住 —— 与地址错误一样在任何注入之前拒绝。附带不经会话机(它存在咕咕这一侧、按普通发送投出),终端照收。
 */
function checkedMessage(
  action: Extract<SessionAction, { action: 'message' }>,
  keyScope: string,
  rows: SessionRow[],
  callerSessionId: string | null,
): { targets: SessionRow[]; plan: MessagePlan } {
  const plan = messagePlan(action, keyScope);
  if (action.then !== undefined && !SESSION_MESSAGE_THEN.includes(action.then)) {
    throw new Error(`then must be one of ${SESSION_MESSAGE_THEN.map((value) => `"${value}"`).join(', ')} (got ${JSON.stringify(action.then)})`);
  }
  if (action.reply_to_message_id !== undefined && !SESSION_MESSAGE_REPLY_TO.test(action.reply_to_message_id)) {
    throw new Error(`reply_to_message_id must be a msg:<uuid> as a delivery's msg gives it (got ${JSON.stringify(action.reply_to_message_id).slice(0, 80)})`);
  }
  if (action.client_message_id !== undefined && (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(action.client_message_id)
    || action.session_ids.length !== 1 || !action.client_message_at || !Number.isFinite(Date.parse(action.client_message_at)))) {
    throw new Error('Account outbox delivery requires one recipient, a stable UUID and timestamp');
  }
  const targets = [...new Set(action.session_ids)].map((sessionId) =>
    assertMessageableTarget(rows, callerSessionId, resolveSessionRow(rows, sessionId)),
  );
  const terminal = plan && 'queue' in plan ? targets.filter((target) => transportOf(target) !== 'acp') : [];
  if (terminal.length) {
    throw new Error(
      `${terminal.map((target) => encodeTypedId('session', target.id)).join(', ')} is a terminal session: delivery "queue" `
      + 'is not supported there — its input goes straight into the engine and gugu cannot hold it back. '
      + 'Nothing was sent; send without it, or with { defer: true }.',
    );
  }
  return { targets, plan };
}

function currentRecipientNote(target: SessionRow) {
  // Another recipient or source bookkeeping may have yielded since preflight.
  // Check the committed row immediately before storing even a deferred message.
  const current = db.select({ archivedAt: sessions.archivedAt, agentStatus: sessions.agentStatus }).from(sessions).where(eq(sessions.id, target.id)).get();
  if (!current) throw new Error(`Session not found: ${target.id}`);
  if (current.archivedAt) throw new SessionArchivedError();
  return agentReceiptNote(sessionStatus({ ...target, ...current }));
}

function directDeliveryReceipt(
  targetId: string,
  result: Awaited<ReturnType<typeof sendMessage>>,
  hasClientMessageId: boolean,
  note: ReturnType<typeof agentReceiptNote>,
): SessionDirectRecipientResult {
  const admitted = result.status === 'delivered' || (hasClientMessageId && result.status === 'accepted');
  // The receipt is the recipient queue's own: a durably queued message is queued, never a failure (a failure invites a
  // resend, and a resend without a stable id is one more copy). A caller with its own stable id (the cloud's
  // client_message_id) keeps its protocol: it holds the message pending until accepted and its resends dedupe here.
  const queued = !admitted && result.status === 'queued' && !hasClientMessageId;
  return {
    to: encodeTypedId('session', targetId),
    status: admitted ? 'delivered' : queued ? 'queued' : 'failed',
    message_id: result.id,
    ...(admitted || queued
      ? (note ? { recipient_note: note } : {})
      : {
          error: result.status === 'outcome-unknown'
            // 耐久收据停在 dispatching = **仍在飞**,不是失败。塌成 failed 会诱发重发,
            // 所以它有自己的码;调用方要重试得先自己判幂等。
            ? { code: 'SESSION_DIRECT_OUTCOME_UNKNOWN', message: 'delivery is still in flight — the durable receipt has not settled' }
            : result.status === 'queued'
              ? { code: 'SESSION_DIRECT_QUEUED', message: 'message is durably queued but has not been admitted' }
              : { code: 'SESSION_DIRECT_DELIVERY_FAILED', message: `delivery ended in status ${result.status}` },
        }),
  };
}

function directDeliveryFailure(
  targetId: string,
  error: unknown,
  recipients: readonly SessionDirectRecipientResult[],
): SessionDirectRecipientResult {
  // 本工具的合同是「每个收件人各自有一句判决」。所以**一旦有人已经收到,这个调用就不许再抛** ——
  // 抛出去会把已投递的那几个连同它们的 message_id 一起丢掉,调用方无从知道谁收到了。
  // 还没有人收到时照旧抛:那时没有要保护的部分结果,响亮失败更清楚。
  if (error instanceof SessionDirectDeliveryError || error instanceof SessionArchivedError) {
    return {
      to: encodeTypedId('session', targetId),
      status: 'failed',
      error: { code: error.code, message: error.message },
    };
  }
  if (!recipients.some((entry) => entry.status !== 'failed')) throw error;
  return {
    to: encodeTypedId('session', targetId),
    status: 'failed',
    error: { code: 'SESSION_DIRECT_HOST_ERROR', message: error instanceof Error ? error.message : String(error) },
  };
}

function prepareDirectMessageText(action: Extract<SessionAction, { action: 'message' }>): string {
  if (!action.text.trim()) throw new Error('message text is required');
  const text = withSessionAttachments(withActivitySource(action.text.trim(), action.source_link), action.attachments);
  if (!text) throw new Error('message text is required');
  if (!Array.isArray(action.session_ids) || action.session_ids.length === 0) {
    throw new Error('message requires at least one session target');
  }
  return text;
}

export async function sendSessionMessage(
  /** 本机发起方的会话 id;发起方在别的机器上时为 null(它不在本机的行里)。 */
  callerSessionId: string | null,
  envelope: DeliveryEnvelope,
  action: Extract<SessionAction, { action: 'message' }>,
  /** Who is sending, for scoping `key`: `session:<id>` or `app:<id>`. */
  keyScope: string,
  rows: SessionRow[],
  signal?: AbortSignal,
): Promise<{ recipients: SessionDirectRecipientResult[] }> {
  signal?.throwIfAborted();
  const text = prepareDirectMessageText(action);
  const { targets, plan } = checkedMessage(action, keyScope, rows, callerSessionId);
  const recipients: SessionDirectRecipientResult[] = [];
  for (const target of targets) {
    signal?.throwIfAborted();
    const messageId = action.client_message_id ?? sessionDirectMessageId(keyScope, target.id, action);
    try {
      if (action.source_link) await rememberActivitySource(target.id, action.source_link);
      const note = currentRecipientNote(target);
      // 附带:目标已经在运行中就当场按普通发送投出;否则存下来(不叫醒),等它进入运行中那一刻再投(session-deferred-messages.ts)。
      if (plan && 'defer' in plan && !sessionIsWorking(target.id)) {
        storeDeferredMessage({ sessionId: target.id, id: messageId, text: envelope(messageId, text), ...plan.defer });
        recipients.push({ to: encodeTypedId('session', target.id), status: 'deferred', message_id: messageId, ...(note ? { recipient_note: note } : {}) });
        // 存下之前那一瞬刚进入运行中的,边沿已经过去了:再看一次,在跑就当场冲。
        if (sessionIsWorking(target.id)) void flushDeferredMessages(target.id);
        continue;
      }
      const result = await sendMessage({
        projectId: target.projectId,
        sessionId: target.id,
        clientMessageId: messageId,
        text: envelope(messageId, text),
        kind: 'session-direct',
        ...(signal ? { signal } : {}),
        ...(plan && 'queue' in plan ? { delivery: plan.queue } : {}),
      });
      recipients.push(directDeliveryReceipt(target.id, result, action.client_message_id !== undefined, note));
    } catch (error) {
      if (signal?.aborted) throw error;
      recipients.push(directDeliveryFailure(target.id, error, recipients));
    }
  }
  return { recipients };
}

/**
 * 不是会话的发信方(这台电脑上的 App:不在 chat 里的 `gugu.dispatch`)告诉一条会话一件事:与
 * `session_message` 的 `session:` 腿同一条投递 —— 收不进就照常唤醒(停过的、被回收的,带着历史接回来)再投。
 * 发起方会话只在 agent 操作 App 页面时有(`from`,它不能发给自己);否则与别的机器上的发起方一样是 null。信封由发信方
 * 那一侧给,这里只管投。送达回 message id,否则带原因抛。
 */
export type HostSessionDeliveryReceipt = {
  id: string;
  status: 'delivered' | 'queued' | 'deferred';
  recovery?: import('../session-life').QueuedDeliveryRecovery;
};

/** Keep admission visible to host-owned deliveries whose completion depends on it. */
export async function messageSessionDeliveryFrom(
  envelope: DeliveryEnvelope,
  sessionId: string,
  text: string,
  /** `queue` / `key` exactly as `session_message` takes them; `keyScope` names the sender (`app:<id>`). */
  options: AppMessageOptions,
): Promise<HostSessionDeliveryReceipt> {
  const action = appMessage(sessionId, text, options);
  const stored = options.receipt ? readAcceptedMessage(sessionDirectMessageId(options.keyScope, sessionId, action)) : undefined;
  const durableEnvelope: DeliveryEnvelope = stored ? () => stored.content : envelope;
  const rows = await allSessionRows();
  const { recipients } = await sendSessionMessage(options.from ?? null, durableEnvelope, action, options.keyScope, rows);
  const [result] = recipients;
  if (result?.status === 'failed' || !result?.message_id) {
    throw Object.assign(new Error(result?.error?.message ?? `the message to session ${sessionId} was not delivered`), { code: result?.error?.code });
  }
  if (result.status === 'queued' && options.recoverPending && transportOf(resolveSessionRow(rows, sessionId)) === 'acp') {
    const life = sessionLife();
    let recovery = life.recoverQueuedDelivery(sessionId, result.message_id, false);
    // Reserve durably before asking Life to start. A crash may consume a reservation without starting;
    // it must never start first and lose the charge. Life rechecks eligibility after the await.
    if (recovery.state === 'needed' && await options.recoverPending(recovery.cause)) {
      recovery = life.recoverQueuedDelivery(sessionId, result.message_id, true);
    }
    return { id: result.message_id, status: result.status, recovery };
  }
  return { id: result.message_id, status: result.status };
}

/** The App-facing receipt keeps its existing id/deferred shape. */
export async function messageSessionFrom(envelope: DeliveryEnvelope, sessionId: string, text: string, options: AppMessageOptions): Promise<{ id: string; deferred?: true }> {
  const result = await messageSessionDeliveryFrom(envelope, sessionId, text, options);
  return { id: result.id, ...(result.status === 'deferred' ? { deferred: true as const } : {}) };
}

/** `from`: the session of the agent that works the App's page (owner 10-14) — it is the one telling, so not itself. */
type AppMessageOptions = { delivery?: 'queue' | 'defer'; key?: string; keyScope: string; from?: string; receipt?: { id: string; at: string }; recoverPending?: (cause: string) => Promise<boolean> };

function appMessage(sessionId: string, text: string, options: AppMessageOptions): Extract<SessionAction, { action: 'message' }> {
  return {
    action: 'message',
    session_ids: [sessionId],
    text,
    ...(options.receipt ? { delivery_id: options.receipt.id, delivery_at: options.receipt.at } : {}),
    ...(options.delivery ? { delivery: options.delivery } : {}),
    ...(options.key !== undefined ? { key: options.key } : {}),
  };
}
