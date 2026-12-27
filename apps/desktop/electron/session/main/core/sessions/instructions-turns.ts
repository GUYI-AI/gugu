import type { TranscriptTurn } from '@gugu/session-core/acp';
import { SESSION_CONTEXT_BY_HOOK } from '@gugu/session-core/agents/plugins/helpers';
import { TURN_CONTEXT_SENT } from '@gugu/session-core/acp/native-prompt';
import { forgetInstructionsTold, instructionsCarried, instructionsQueuedIn } from '@gugu/core/local/agent/agentInstructions';
import { guguAgentUserIdForSession } from '@main/core/sessionpage/sessionpage-session-agent';
import { log } from '@main/lib/logger';

type Committed = { sessionId: string; providerId?: string; source: string; turn: TranscriptTurn };

const forgotten = new Set<string>();

/**
 * A harness without a SessionStart hook is given its session context (the owner's instructions in it) only once: a
 * compaction replaces that with a summary. Its agent's next delivery tells the instructions again (`agentInstructions.ts`).
 * Claude Code and Codex read the context again themselves on compaction. A compaction is taken once, live and completed.
 */
export async function forgetInstructionsAfterCompaction({ sessionId, providerId, source, turn }: Committed): Promise<void> {
  if (source !== 'live' || !providerId || SESSION_CONTEXT_BY_HOOK.has(providerId)) return;
  const fresh = completedCompactions(turn.items).filter(id => !forgotten.has(`${sessionId}:${id}`));
  if (!fresh.length) return;
  for (const id of fresh) forgotten.add(`${sessionId}:${id}`);
  const agentUserId = await guguAgentUserIdForSession(sessionId, process.env);
  if (agentUserId) forgetInstructionsTold(agentUserId);
}

function completedCompactions(items: readonly TranscriptTurn['items'][number][]): string[] {
  return items.flatMap(item => item.kind === 'tool-group' ? completedCompactions(item.children as TranscriptTurn['items'])
    : item.kind === 'compaction' && item.status === 'completed' ? [item.compactionId] : []);
}

/** A live turn that carried handed-over instructions makes them told (the settings page's 「已生效」). */
export async function noteInstructionsCarried({ sessionId, source, turn }: Committed): Promise<void> {
  if (source !== 'live') return;
  const sent = turn.items.flatMap(item => item.kind === 'message' && item.role === 'user' && typeof item._meta?.[TURN_CONTEXT_SENT] === 'string'
    ? [item._meta[TURN_CONTEXT_SENT] as string] : []);
  if (!instructionsQueuedIn(sent)) return;
  const agentUserId = await guguAgentUserIdForSession(sessionId, process.env);
  if (agentUserId && instructionsCarried(agentUserId, sent)) log.info('Owner instructions: carried by a turn', { agentUserId, sessionId });
}
