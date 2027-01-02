import { useCallback } from 'react';
import type { QuestionAnswer, Settlement } from '@gugu/session-core/session-record/contract';
import { AgentQuestionCard } from '@/components/chat/AgentQuestionCard';
import { rpcOn } from '@renderer/lib/ipc';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { useSessionHostAsk } from './use-session-host-ask';

const HOST_QUESTIONS = ['agent-question', 'harness-form'] as const;

/**
 * An agent's question (`session_ask_user`, or an ACP form its turn waits on) on its own session page — the card its private chat shows, answered through the
 * same `respond` on the machine the session runs on; whoever answers first (here, the chat, the phone) settles it. Above a
 * chat-UI session's composer, under a terminal session's terminal. A discussion receipt remains after the wait ends.
 */
export function SessionHostQuestion({
  sessionId,
  settlements,
}: {
  sessionId: string | null;
  /** What the page's own feed already holds of this session's asks; absent = follow the timeline here. */
  settlements?: Readonly<Record<string, Settlement>> | null;
}) {
  const ask = useSessionHostAsk(sessionId, HOST_QUESTIONS, true, settlements);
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
  if (!sessionId || !ask) return null;
  return (
    <div className="px-2 pt-1" data-testid="session-host-question" data-composer-top-band="question">
      <AgentQuestionCard key={ask.itemId} scope={sessionId} settlement={ask} respond={respond} onDiscuss={onDiscuss} />
    </div>
  );
}
