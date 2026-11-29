import type { MessageRecipientFacts } from '@gugu/core/shared/ui/messageState'
import type { HeldMessage } from '@gugu/core/shared/ui/systemNotice'
import type { MessageListRowProps } from './MessageList'

const none = () => undefined
const NO_READS: Record<string, number> = {}
const NO_WAITS: ReadonlyMap<string, HeldMessage> = new Map()
const NO_FACTS: MessageRecipientFacts = { agentIds: new Set(), wakes: new Map() }
const NO_SELECTION = new Set<string>()

/**
 * Row props for a message list that is only looked at (MessageList readOnly, a preview): what its rows draw, and nothing
 * they do. No read state either: a preview's read rings could only be stale.
 */
export function readOnlyRowProps(view: Pick<MessageListRowProps, 'rows' | 'messages' | 'isGroupChat' | 'threeParty' | 'memberProfiles' | 'topicAnchors'>): MessageListRowProps {
  return {
    ...view, mobile: false, flashMessageId: null, memberReadSeqs: NO_READS, deliveryWaits: NO_WAITS, recipientFacts: NO_FACTS,
    onReaction: none, readReceiptHandle: undefined, onQuote: none, onForward: none, onDelete: none, onVisible: none, memberProfileOpener: undefined,
    // Given, so a topic anchor still draws; the list is inert, nothing calls it.
    onOpenTopic: undefined, onOpenTopicAnchor: none, agentFloodNoticeMessageId: undefined, onAgentFloodUndone: undefined,
    onOpenFile: undefined, onMentionMember: undefined, selectMode: false, selectedIds: NO_SELECTION, onToggleSelect: none, onEnterSelectMode: undefined,
  }
}
