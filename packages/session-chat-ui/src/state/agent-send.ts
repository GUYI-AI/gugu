/**
 * agent 经 message_send / session_message 说出去的那段话,发到了哪里 —— 那一行去向怎么写。
 * 桌面(`agent-send.def`)与手机会话页(`agent-send-part`)读的都是这一份;哪些调用算、去向怎么认在 session-core `agentSendOf`。
 * 纯函数,不碰 Solid / React。
 */
import type { AgentSendTarget } from '@gugu/session-core/session-record/reply-process';
import type { ChatTranslator } from '@session-chat/localization';
import type { SelfIdentity } from '@session-chat/lib/self-identity';

/**
 * The host resolves the actual chat name; an unknown name stays explicitly unavailable.
 */
export function agentSendLabel(to: AgentSendTarget, translate: ChatTranslator, chatName: (chatId: string) => string | null, self?: SelfIdentity | null): string {
  if (to.kind === 'session') {
    return to.count > 1 ? translate('transcript.agentSendToSessions', { count: to.count }) : translate('transcript.agentSendToSession');
  }
  if (self && to.recipientUserId === self.userId && !to.whisper) return translate('transcript.agentSendToYou');
  // 回到它正在答的那个私聊:写对方的名字(宿主给私聊起的名字从主人这边看就是 agent 自己,MBP 验收 10-28)。
  const chatId = to.conversationId ?? to.chatId;
  const chat = to.peer ?? (chatId ? chatName(chatId) : null);
  if (to.whisper) return chat ? translate('transcript.agentSendWhisperIn', { chat }) : translate('transcript.agentSendWhisper');
  return chat ? translate('transcript.agentSendTo', { chat }) : translate('transcript.agentSendToChat');
}
