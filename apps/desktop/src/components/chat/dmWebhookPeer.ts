import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { MemberProfileCardModel } from '../MemberProfileCard'

/**
 * The agent a private chat can take webhooks for: the other seat, when it is the viewer's own agent (the only private chat
 * the webhook chain accepts, gugu-supabase agent_dm_webhooks). Null for any other chat.
 */
export function ownAgentPeer(chat: ChatItem, members: readonly MemberProfileCardModel[], viewerId: string | null): MemberProfileCardModel | null {
  if (chat.kind !== 'dm' || !viewerId || members.length !== 2) return null
  return members.find(member => member.type === 'agent' && member.ownerUserId === viewerId) ?? null
}
