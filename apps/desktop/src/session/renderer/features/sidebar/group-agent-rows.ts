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
  // Only rank sessions the inner column could still show. A newer DM or departed group must not mask one.
  const rows = new Map<string, { entry: ChatAgentEntry; agentUserId: string; home: NonNullable<ReturnType<typeof homeOf>> }>();
  for (const entry of families.entries) {
    const agentUserId = entry.agentUserId;
    if (!agentUserId) continue;
    const home = homeOf(entry);
    if (!home || archived.has(home.chatId)) continue;
    const current = rows.get(agentUserId)?.entry;
    // Prefer a top-level session over a copy under another agent, then the most recent of its kind.
    if (current) {
      const sameLevel = !!entry.parentSessionId === !!current.parentSessionId;
      if (sameLevel ? compareAgentEntries(entry, current) >= 0 : !!entry.parentSessionId) continue;
    }
    rows.set(agentUserId, { entry, agentUserId, home });
  }
  return [...rows.values()].sort((a, b) => compareAgentEntries(a.entry, b.entry));
}
