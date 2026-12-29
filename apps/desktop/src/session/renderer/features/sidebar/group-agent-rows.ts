import type { ChatSummary } from '@/lib/chatSummariesBridge';
import { compareAgentEntries, type AgentFamilies, type ChatAgentEntry } from './chat-agents';
import { homeGroupOf } from './inner-sidebar-scope';

/** Use the same home as the inner column. A child's own identity can be managed even before it has a DM. */
export function groupAgentSessions(
  families: AgentFamilies,
  chats: ReadonlyMap<string, ChatSummary>,
  archived: ReadonlySet<string>
) {
  const homes = new Map<string, ReturnType<typeof homeGroupOf>>();
  const homeOf = (entry: ChatAgentEntry): ReturnType<typeof homeGroupOf> => {
    if (homes.has(entry.id)) return homes.get(entry.id) ?? null;
    homes.set(entry.id, null); // A broken parent cycle has no home.
    const parent = entry.parentSessionId && families.byId.get(entry.parentSessionId);
    const home = parent ? homeOf(parent) : homeGroupOf(entry.bornInChatId, chats);
    homes.set(entry.id, home);
    return home;
  };
  const seen = new Set<string>();
  return [...families.entries].sort(compareAgentEntries).flatMap((entry) => {
    const agentUserId = entry.agentUserId;
    if (!agentUserId || seen.has(agentUserId)) return [];
    // Prefer the agent's own latest top-level conversation to copies under another agent.
    const own = families.topLevelOf.get(agentUserId)?.[0];
    if (own && own !== entry) return [];
    const home = homeOf(entry);
    if (!home || archived.has(home.chatId)) return [];
    seen.add(agentUserId);
    return [{ entry, agentUserId, home }];
  });
}
