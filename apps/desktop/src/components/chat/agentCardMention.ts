import { createContext, useContext } from 'react'
import type { GroupRosterCandidate } from '@/lib/mention'

export type AgentCardMention = {
  chatId: string
  candidates: readonly GroupRosterCandidate[]
  insert: (target: { id: string; name: string; keepSelection: true }) => void
}
export const AgentCardMentionContext = createContext<AgentCardMention | null>(null)

export function useAgentCardMention(chatId: string | null | undefined, agentId: string | null, close?: () => void) {
  const scope = useContext(AgentCardMentionContext)
  const target = scope && scope.chatId === chatId && scope.candidates.find(member => member.id === agentId && member.type === 'agent')
  return target && scope ? () => { close?.(); scope.insert({ id: target.id, name: target.name, keepSelection: true }) } : undefined
}
