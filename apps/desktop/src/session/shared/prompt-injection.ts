/** 多行怎么写进 TUI 只看这一家的声明(`promptInput.multiline`),❌ 按引擎名特判。 */
export function buildPromptInjectionPayload(args: {
  text: string;
  forceBracketedPaste?: boolean;
  multilineEncoding?: 'bracketed-paste' | 'plain';
}): string {
  const trimmed = args.text.trim();
  const hasMultilinePayload = trimmed.includes('\n');
  const shouldUseBracketedPaste = args.forceBracketedPaste
    || (args.multilineEncoding !== 'plain' && hasMultilinePayload);
  if (!shouldUseBracketedPaste) return trimmed;
  return `\x1b[200~${trimmed}\x1b[201~`;
}

export type SessionpageChatContext = {
  chatId: string
  /**
   * #2347 — whether this session's agent is confirmed to sit in the chat. Joining happens when the cloud identity lands
   * and can be refused (a full group, approval required), so only a landed identity whose roster records the chat is
   * `member`. Anything else is `unconfirmed`: the block never claims it.
   */
  membership: 'member' | 'unconfirmed'
  /** Why joining the chat failed, when it did (the roster keeps it); a join still pending approval has none. */
  joinFailure?: string
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function buildSessionpageChatContextBlock(input?: SessionpageChatContext): string {
  const chatId = input?.chatId.trim()
  if (!chatId) return ''
  // Only the half that can be read: whoever spawned this session, or was spawned by it, may be in another chat or on another
  // machine; for them session_spawn's message_route is session_message.
  return `<gugu_chat_context>
<chat chat_id="${escapeXml(chatId)}" />
${input!.membership === 'member' ? MEMBER_CHAT_TEXT : UNCONFIRMED_CHAT_TEXT}${input!.membership !== 'member' && input!.joinFailure ? `\nJoining it failed: ${escapeXml(input!.joinFailure)}. You are not a member; your owner can retry the join from this session's page.` : ''}
session_message reaches one session point-to-point and appears in no chat. Use it only for a session outside this chat, and for content this chat must not see, such as a credential.
</gugu_chat_context>
`
}

const MEMBER_CHAT_TEXT = 'This session was created in the chat above and is a member of it. When talking to another session in this chat, default to it: call message_send on the chat_id above, naming whoever should act in to_user_ids, so the collaboration is visible there. That covers the whole exchange, not just the hand-off.'
const UNCONFIRMED_CHAT_TEXT = 'This session was created in the chat above, but is not confirmed as a member: it joins when its identity is set up, and joining can be refused, for example when the group is full or needs approval. You are a member only if profile_whoami lists this chat_id in your groups. If it does, default to that chat with message_send, naming whoever should act in to_user_ids. If it does not, say so plainly whenever it matters, never claim to be a member, and reach other sessions with session_message.'
