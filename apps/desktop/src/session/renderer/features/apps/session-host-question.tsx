import { useCallback } from 'react';
import type { QuestionAnswer, Settlement } from '@gugu/session-core/session-record/contract';
import { AgentQuestionCard } from '@/components/chat/AgentQuestionCard';
import { rpcOn } from '@renderer/lib/ipc';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { useSessionHostAsk } from './use-session-host-ask';

const AGENT_QUESTION = ['agent-question'] as const;

/**
 * An agent's question (`session_ask_user`) on its own session page — the card its private chat shows, answered through the
 * same `respond` on the machine the session runs on; whoever answers first (here, the chat, the phone) settles it. Above a
 * chat-UI session's composer, where a discussion receipt remains after the wait ends; over a terminal session's terminal, only while the
 * agent waits (`pendingOnly`).
 */
export function SessionHostQuestion({
  sessionId,
  settlements,
  pendingOnly = false,
}: {
  sessionId: string | null;
  /** What the page's own feed already holds of this session's asks; absent = follow the timeline here. */
  settlements?: Readonly<Record<string, Settlement>> | null;
  /** Only while the agent waits: a card over a terminal leaves with the wait, its receipt staying in the chat. */
  pendingOnly?: boolean;
}) {
  const ask = useSessionHostAsk(sessionId, AGENT_QUESTION, !pendingOnly, settlements);
  const onDiscuss = useCallback(async () => {
    if (!sessionId || !ask) throw new Error('No question is asked here');
    const result = await rpcOn(machineRegistry.machineOf(sessionId)).sessionTimeline.sessionRespond({ conversationId: sessionId, itemId: ask.itemId, kind: 'question', discuss: true, by: 'desktop' });
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  }, [sessionId, ask]);
  const respond = useCallback(
    async (answers: readonly QuestionAnswer[]) => {
      if (!sessionId || !ask) throw new Error('No question is asked here');
      const result = await rpcOn(machineRegistry.machineOf(sessionId)).sessionTimeline.sessionRespond({
        conversationId: sessionId,
        itemId: ask.itemId,
        kind: 'question',
        answers,
        by: 'desktop',
      });
      if (!result.ok) throw new Error(result.error.message);
      return result.value;
    },
    [sessionId, ask]
  );
  if (!sessionId || ask?.origin?.source !== 'agent-question') return null;
  return (
    <div className="px-2 pt-1" data-testid="session-host-question" data-composer-top-band="question">
      <AgentQuestionCard key={ask.itemId} scope={sessionId} settlement={ask} respond={respond} onDiscuss={onDiscuss} />
    </div>
  );
}
