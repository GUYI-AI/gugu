import { useMemo, type ReactNode } from 'react'
import { useComposerVerb } from '@/lib/composerVerbBridge'
import { useChatStoreSelect } from '@/store/chatContext'
import { AgentCardMentionContext, type AgentCardMention } from './agentCardMention'

type ScopeProps = AgentCardMention & { enabled: boolean; revealComposer?: (chatId: string) => void; children: ReactNode }

/** A card can write only to the composer that rendered it, including cards portaled out of a group's members page. */
export function AgentCardMentionScope({ chatId, enabled, candidates, insert, revealComposer, children }: ScopeProps) {
  const verb = useComposerVerb(chatId)
  const draftWhisper = useChatStoreSelect(store => store.draftWhispers[chatId])
  const scope = useMemo<AgentCardMention | null>(() => enabled && !verb && !draftWhisper ? {
    chatId, candidates, insert: target => { revealComposer?.(chatId); insert(target) },
  } : null, [chatId, candidates, enabled, verb, draftWhisper, revealComposer, insert])
  return <AgentCardMentionContext.Provider value={scope}>{children}</AgentCardMentionContext.Provider>
}
