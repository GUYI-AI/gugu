import { useMemo } from 'react'
import { useChatSummaries, useContactAliasMap } from '@/lib/chatSummariesBridge'
import { shownAs } from '@/lib/contactDisplayName'
import { useAgentActivityMs } from '@/hooks/useAgentActivityMs'
import { matchText } from '@/lib/mentionMatch'
import { rankMentionCandidates } from '@/lib/mentionRanking'
import { useChatRoster } from '@/components/chat/useGroupMentionProvider'
import { rankPickMatches } from '@/lib/pick/rankMatches'
import type { SearchChip } from './search-session'
import { useIdentities, useSelfId } from './use-global-search'

/** The scope being typed at the end of the box: `from:` or `in:` and what follows it so far. */
export type ScopeToken = { key: 'from' | 'in'; partial: string; start: number }

/** One row the panel offers for a `from:` / `in:` being typed; picking it becomes `chip`. */
export type ScopeCandidate = { id: string; name: string; userId: string; chatId: string | null; chip: SearchChip }

const LIMIT = 8

export function scopeTokenAt(text: string): ScopeToken | null {
  const match = /(^|\s)(from|in):(\S*)$/i.exec(text)
  return match ? { key: match[2]!.toLowerCase() as 'from' | 'in', partial: match[3]!, start: match.index + match[1]!.length } : null
}

/**
 * Who or where a `from:` / `in:` can name, best first, in the orders those words are already resolved by:
 * - `from:` inside a group: its members, ranked by the group composer's @ (`rankMentionCandidates`), then me;
 *   inside a DM or an agent chat: the other side, then me;
 * - `from:` anywhere else: everyone known, by `rankPickMatches` (what `from:<name>` resolves to);
 * - `in:`: conversations, by `rankPickMatches` (what `in:<name>` resolves to).
 */
export function useScopeCandidates(token: ScopeToken | null, inChatId: string | null): ScopeCandidate[] {
  const summaries = useChatSummaries()
  const identities = useIdentities()
  const aliases = useContactAliasMap()
  const me = useSelfId()
  const summary = inChatId ? summaries.get(inChatId) : undefined
  // The panel is a session-page root: the identity cache reaches it through the directory bridge (❌ the chat store's
  // context, which is not mounted above it and would read as no one).
  const { members: roster } = useChatRoster(token?.key === 'from' ? inChatId : null, summary?.kind, identities)
  const agentIds = useMemo(() => roster.filter((member) => member.type === 'agent').map((member) => member.id), [roster])
  const activityMs = useAgentActivityMs(agentIds, identities)
  return useMemo(() => {
    if (!token) return []
    const { partial } = token
    // The row reads as I call them; the chip keeps their own name and is aliased where drawn, so it follows a changed alias.
    const person = (userId: string, name: string): ScopeCandidate => ({ id: `from:${userId}`, name: shownAs(name, aliases[userId]), userId, chatId: null, chip: { kind: 'from', userId, name } })
    if (token.key === 'in') {
      return rankPickMatches([...summaries], partial, ([, chat]) => [chat.name, chat.alias]).slice(0, LIMIT)
        .map(([chatId, chat]) => ({ id: `in:${chatId}`, name: chat.alias || chat.name || '', userId: '', chatId, chip: { kind: 'in', chatId } }))
    }
    if (!inChatId) {
      return rankPickMatches(Object.entries(identities), partial, ([id, identity]) => [identity.display_name, aliases[id]]).slice(0, LIMIT)
        .map(([userId, identity]) => person(userId, identity.display_name ?? ''))
    }
    const nameOf = (userId: string) => identities[userId]?.display_name ?? ''
    // Found by my name for them or their own, as the composer's @ finds them.
    const named = (userId: string) => !partial || [aliases[userId], identities[userId]?.display_name].some((name) => !!name && matchText(name, partial))
    const others = roster.length
      ? rankMentionCandidates(roster.filter((member) => member.id !== me).map((member) => ({ ...member, alias: aliases[member.id] })), partial, { chatId: inChatId, currentUserId: me, messages: [], activityMs, now: Date.now() })
        .map((member) => person(member.id, member.name))
      : summary?.peerUserId && summary.peerUserId !== me && named(summary.peerUserId)
        ? [person(summary.peerUserId, nameOf(summary.peerUserId))] : []
    const self = me && named(me) ? [person(me, nameOf(me))] : []
    return [...others.slice(0, LIMIT), ...self]
  }, [token, inChatId, summaries, identities, aliases, me, roster, summary, activityMs])
}
