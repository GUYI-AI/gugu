import { randomUUID } from 'node:crypto';
import type { QuestionForm } from '@gugu/session-core/acp/question-form';
import type { QuestionAnswer } from '@gugu/session-core/session-record/contract';

/** A session's question, or (`ask: null`) that it is no longer waited for. */
export type FormAsk = Pick<QuestionForm, 'toolCallId' | 'questions'>;
export type FormAsked = { sessionId: string; requestId: string; ask: FormAsk | null };
/** The person's answers; `decline` = they dismissed it; `cancel` = it was not answered at all. */
export type FormAnswer = readonly QuestionAnswer[] | 'decline' | 'cancel';

/** The question forms agents have open, waiting for the host process to answer. */
export function createFormAsks(emit: (event: FormAsked) => void) {
  const waiting = new Map<string, (answer: FormAnswer) => void>();
  return {
    ask(sessionId: string, ask: FormAsk, signal: AbortSignal): Promise<FormAnswer> {
      const requestId = randomUUID();
      return new Promise((resolve) => {
        const answer = (value: FormAnswer) => {
          signal.removeEventListener('abort', gone);
          waiting.delete(requestId);
          resolve(value);
        };
        const gone = () => {
          emit({ sessionId, requestId, ask: null });
          answer('cancel');
        };
        waiting.set(requestId, answer);
        signal.addEventListener('abort', gone, { once: true });
        emit({ sessionId, requestId, ask });
      });
    },
    answer({ requestId, answer }: { requestId: string; answer: FormAnswer }): void {
      waiting.get(requestId)?.(answer);
    },
  };
}
