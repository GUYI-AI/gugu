/**
 * A question an agent asks with an ACP form while its turn waits (`question-form.ts`): asked on the session's question
 * card like any other Ask, and answered back into the form. It lives as long as the turn that holds the call — nothing
 * durable: a stop, a closed session or a restarted runtime withdraws it.
 */
import type { SettlementQuestion, QuestionAnswer } from '@gugu/session-core/session-record/contract';
import { ask } from '@main/core/asks';

type Asked = { toolCallId: string; questions: SettlementQuestion[] };
type Answer = readonly QuestionAnswer[] | 'decline' | 'cancel';

const open = new Map<string, AbortController>();

async function answered(sessionId: string, requestId: string, { toolCallId, questions }: Asked): Promise<Answer> {
  const controller = new AbortController();
  open.set(requestId, controller);
  try {
    const first = questions[0]!;
    const answer = await ask(sessionId, {
      // The tool call's id: the record's own reading of the call and this live question are one item.
      itemId: toolCallId,
      kind: 'question',
      title: first.question,
      options: [...first.options],
      questions,
      skippable: true,
      askedAt: Date.now(),
      origin: { source: 'harness-form' },
    }, { signal: controller.signal });
    if (typeof answer === 'string') return 'cancel';
    return answer.answers ?? 'decline';
  } finally {
    open.delete(requestId);
  }
}

/** The runtime's event: a question (`ask`), or that it no longer waits (`ask: null`). */
export async function onFormAsked(
  { sessionId, requestId, ask: asked }: { sessionId: string; requestId: string; ask: Asked | null },
  answer: (value: Answer) => Promise<unknown>
): Promise<void> {
  if (!asked) {
    open.get(requestId)?.abort();
    return;
  }
  // The agent's turn waits for this answer: asking that fails must still end the wait.
  let value: Answer = 'cancel';
  try {
    value = await answered(sessionId, requestId, asked);
  } finally {
    await answer(value);
  }
}

/** The runtime that asked is gone: nothing waits for these answers. */
export function withdrawFormAsks(): void {
  for (const controller of open.values()) controller.abort();
}
