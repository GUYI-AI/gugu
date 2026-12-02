import { sessionName } from '../session-name';
import type { RemoteSessionCaller } from '@gugu/session-core/session-record/contract';
import {
  buildSessionDirectEnvelope,
  formatDeliveryTimestamp,
} from '@gugu/core/local/agent/deliveryEnvelope';
import { getPlugin } from '../../agents/plugin-registry';
import type { DeliveryEnvelope, EnvelopeSender, SessionAction, SessionRow } from './types';

export async function localEnvelopeSender(caller: SessionRow): Promise<EnvelopeSender> {
  return { sessionId: caller.id, title: sessionName(caller) };
}

/** 别的机器上的发信人:名字后面带上机器名 —— 收信的 agent 与看转录的人都要知道这句话从哪台机器来。 */
export function remoteEnvelopeSender(caller: RemoteSessionCaller): EnvelopeSender {
  const name = caller.name?.trim() || providerDisplayName(caller.harness) || null;
  const device = caller.deviceLabel?.trim();
  return { sessionId: caller.sessionId, title: name && device ? `${name} (${device})` : name ?? device ?? null };
}

/**
 * 身份一时查不到(还在重建 / 这条会话还没挂上身份)时,发信人退回**这一家智能体的名字**。
 * ❌ 不退回空 —— 空的 `from` 会让收信方界面只剩 `session:<uuid>` 可显示,那是内部 id 进了人眼。
 */
function providerDisplayName(providerId: string | null | undefined): string | null {
  if (!providerId) return null;
  try {
    return getPlugin(providerId).metadata.name;
  } catch {
    return null;
  }
}

/**
 * 普通 session-direct 的字节 = [[device-command-runtime]] 那个**跨渠道统一信封**（#4280）。
 *
 * 本域只提供发信 session 的地址（`from_id="session:<id>"`）与它的名字；形状、格子清单以及那句贴着
 * 这一轮的回路提示（`arrival`，取值点名 `session_message`）都归 core 的唯一 producer。本域自己拼壳
 * 的那一版已退役——正是「两个属主」让 agent→agent 渠道一直没有回复指引。
 */
export function sessionDirectEnvelope(
  sender: EnvelopeSender,
  messageId: string,
  text: string,
  said: Pick<Extract<SessionAction, { action: 'message' }>, 'then' | 'reply_to_message_id' | 'delivery_at' | 'client_message_at'> = {},
): string {
  return buildSessionDirectEnvelope({
    senderSessionId: sender.sessionId,
    senderTitle: sender.title,
    messageId,
    content: text,
    at: formatDeliveryTimestamp(said.client_message_at ?? said.delivery_at ?? new Date().toISOString()),
    then: said.then,
    inReplyTo: said.reply_to_message_id,
  });
}

/** A session's first turn as session-direct writes it: the sending session's envelope. */
export function envelopeOf(sender: EnvelopeSender): DeliveryEnvelope {
  return (messageId, text) => sessionDirectEnvelope(sender, messageId, text);
}
