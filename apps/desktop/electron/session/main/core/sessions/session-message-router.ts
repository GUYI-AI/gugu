import type { SessionMessage, SessionMessageDelivery } from '@shared/core/sessions/sessions';

/**
 * 一条消息一个注入口。一段连续的 session-direct 投递前先并成**一条**标准消息,再从这里进去 ——
 * ❌ 没有 `messages[]` 旁路:那会让每个 adapter 各写一份 merge,而重复的 merge 已经漂过一次。
 */
export type SessionMessageRouter = (
  sessionId: string,
  message: SessionMessage & { delivery?: SessionMessageDelivery },
  signal?: AbortSignal,
  /** Trusted host-only owner/epoch check; never serialized with the message. */
  beforeAdmission?: () => void,
) => Promise<
  | { status: 'not-ready'; preserve?: boolean; reason?: string }
  | { status: 'accepted'; messageId: string; nativeReceiptId?: string }
>;

let router: SessionMessageRouter | null = null;

export function setSessionMessageRouter(next: SessionMessageRouter | null): void {
  router = next;
}

export function getSessionMessageRouter(): SessionMessageRouter | null {
  return router;
}
