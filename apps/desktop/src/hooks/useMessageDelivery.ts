import { useMemo } from 'react'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { MessageAgentWakes, MessageRecipientFacts } from '@gugu/core/shared/ui/messageState'
import { deliveryWaits as deriveDeliveryWaits, type HeldMessage } from '@gugu/core/shared/ui/systemNotice'
import type { MemberProfileCardModel } from '@/components/MemberProfileCard'

const NO_BOTS: ReadonlyMap<string, unknown> = new Map()

/**
 * Who my messages are delivered to, and which of them still wait for an agent no running instance can reach.
 * One source for the main line, a topic and Quick Chat: the agents each message wakes and the line's agents.
 * The read receipt's denominators and the delivery waits both come from it.
 */
export function useMessageDelivery(
  messages: readonly MessageItem[],
  memberReadSeqs: Record<string, number>,
  memberProfiles: Record<string, MemberProfileCardModel> = {},
  memberJoinSeqs?: Record<string, number>,
  bots: ReadonlyMap<string, unknown> = NO_BOTS,
): { recipientFacts: MessageRecipientFacts; deliveryWaits: ReadonlyMap<string, HeldMessage> } {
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
  const recipientFacts = useMemo(() => ({ agentIds, wakes, joins: memberJoinSeqs }), [agentIds, wakes, memberJoinSeqs])
  const botKey = [...bots.keys()].sort().join(',')
  const deliveryWaits = useMemo(() => deriveDeliveryWaits(messages, memberReadSeqs, wakes, new Set(botKey.split(','))), [messages, memberReadSeqs, wakes, botKey])
  return { recipientFacts, deliveryWaits }
}
