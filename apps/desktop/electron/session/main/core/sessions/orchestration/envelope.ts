import { sessionName } from '../session-name';
import type { RemoteSessionCaller } from '@gugu/session-core/session-record/contract';
import { buildSessionDirectEnvelope, formatDeliveryTimestamp } from '@gugu/core/local/agent/deliveryEnvelope';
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

// 身份未就绪时用已注册的引擎名，避免转录只剩内部会话 ID。
function providerDisplayName(providerId: string | null | undefined): string | null {
  if (!providerId) return null;
  try {
    return getPlugin(providerId).metadata.name;
  } catch {
    return null;
  }
}

// #4280 session-direct 只提供发送身份和时间，回路提示由跨渠道统一信封写，避免本机与设备发出的字节分叉。
// 信封与回复指引由 core 统一生成，与设备命令通道一致。
export function sessionDirectEnvelope(
  sender: EnvelopeSender,
  messageId: string,
  text: string,
  said: Pick<Extract<SessionAction, { action: 'message' }>, 'then' | 'reply_to_message_id' | 'delivery_at' | 'client_message_at' | 'context'> = {},
): string {
  return buildSessionDirectEnvelope({
    senderSessionId: sender.sessionId,
    senderTitle: sender.title,
    messageId,
    content: text,
    at: formatDeliveryTimestamp(said.client_message_at ?? said.delivery_at ?? new Date().toISOString()),
    then: said.then,
    inReplyTo: said.reply_to_message_id,
    context: said.context,
  });
}

/** A session's first turn as session-direct writes it: the sending session's envelope. */
export function envelopeOf(sender: EnvelopeSender): DeliveryEnvelope {
  return (messageId, text) => sessionDirectEnvelope(sender, messageId, text);
}
