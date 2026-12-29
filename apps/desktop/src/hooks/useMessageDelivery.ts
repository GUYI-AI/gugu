import { useMemo } from 'react'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { MessageAgentWakes, MessageRecipientFacts } from '@gugu/core/shared/ui/messageState'
import type { MemberProfileCardModel } from '@/components/MemberProfileCard'

/**
 * Who my messages are delivered to, the read receipt's denominators.
 * One source for the main line, a topic and Quick Chat: the agents each message wakes and the line's agents.
 */
export function useMessageDelivery(
  messages: readonly MessageItem[],
  memberProfiles: Record<string, MemberProfileCardModel> = {},
  memberJoinSeqs?: Record<string, number>,
): MessageRecipientFacts {
  // The agents my messages wake come on their rows (a message row's `wakes`; a page read's overlays). They never change
  // once known, so this view's map only changes when the set of known ids does: rows keep their memo across unrelated
  // store changes (see MessageList's #1163 note).
  const knownKey = useMemo(() => messages
    .filter((message) => message.is_mine && message.seq > 0 && !message.retracted_at && message.wakes)
    .map((message) => `${message.id}:${message.wakes!.join(' ')}`).join(','), [messages])
  const wakes = useMemo<MessageAgentWakes>(
    () => new Map(knownKey ? knownKey.split(',').map((known) => {
      const [id, agents] = known.split(':') as [string, string]
      return [id, new Set(agents ? agents.split(' ') : [])]
    }) : []),
    [knownKey],
  )
  const agentKey = useMemo(() => Object.values(memberProfiles).filter((profile) => profile.type === 'agent').map((profile) => profile.id).sort().join(','), [memberProfiles])
  const agentIds = useMemo(() => new Set(agentKey ? agentKey.split(',') : []), [agentKey])
  // A member is not counted for what was sent before they joined (@@@roster-delta).
  return useMemo(() => ({ agentIds, wakes, joins: memberJoinSeqs }), [agentIds, wakes, memberJoinSeqs])
}
