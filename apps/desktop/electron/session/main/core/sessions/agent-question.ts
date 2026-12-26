import { randomUUID } from 'node:crypto';
import type { HarnessAsk } from '@gugu/session-core/acp';
import { ask } from '../asks';
import { readSessionRow } from '../session-timeline/session-rows';
import { deliverAgentQuestionAnswer, questionDeliveryPayload, type HarnessQuestion } from './agent-question-delivery';
import { agentSettlementQuestions, type AgentQuestionInput } from './agent-question-model';
import { readAgentQuestionRecords } from './agent-question-store';

/** Put the card on the session and send its answer back through the session's inbox. */
async function raiseQuestion(input: {
  sessionId: string; projectId: string; itemId: string; sourceLink?: string;
  questions: AgentQuestionInput[]; harness?: HarnessQuestion;
}) {
  const { itemId } = input;
  const answerMessageId = randomUUID();
  const questions = agentSettlementQuestions(input.questions);
  if (!questions.length || questions.some((q) => new Set(q.options.map((o) => o.optionId)).size !== q.options.length)) throw new Error('Questions require distinct options');
  const request = {
    itemId, kind: 'question', title: questions[0].question, questions, options: questions[0].options, askedAt: Date.now(), skippable: true, canDiscuss: true,
    origin: { source: 'agent-question', payload: questionDeliveryPayload(input.sourceLink, answerMessageId, undefined, input.harness) },
  } as const;
  const answer = ask(input.sessionId, request, { signal: new AbortController().signal });
  const immediate = await Promise.race([answer, Promise.resolve(undefined)]);
  if (typeof immediate === 'string') throw new Error(`Question could not be published: ${immediate}`);
  deliverAgentQuestionAnswer(input.sessionId, input.projectId, request, answerMessageId, answer);
}

/**
 * The card outlives its MCP request. Its explicit answer returns through the durable session inbox. The tool returns at
 * once (the agent's turn goes on), but the session waits on the person until it is answered or withdrawn: a question wait,
 * so the Agent card, the sidebar row and the rail read 「需要你」 meanwhile (gugu-dev#181 ⑨).
 */
export async function postAgentQuestion(input: {
  sessionId: string; projectId: string; sourceLink?: string;
  questions: AgentQuestionInput[];
}) {
  const itemId = `agent-question:${randomUUID()}`;
  await raiseQuestion({ ...input, itemId });
  return { state: 'pending', question_id: itemId, ...(input.sourceLink ? { source_link: input.sourceLink } : {}),
    next: 'The card is waiting for explicit submission. Continue receiving other requests; its answer arrives as a new gugu_question_answer delivery. Do not poll or treat pending as consent.' };
}

/**
 * The same card for a question the harness asked with its own tool and did not wait for (`harness-ask.ts`). The turn goes
 * on or has ended; the answer is the person's next input either way. One ask is one card, however often it is reported.
 */
export async function postHarnessQuestion(sessionId: string, asked: HarnessAsk): Promise<void> {
  const row = readSessionRow(sessionId);
  if (!row) throw new Error('The session that asked is not here');
  const itemId = `agent-question:harness:${asked.key}`;
  if (readAgentQuestionRecords(sessionId).some((item) => item.itemId === itemId)) return;
  await raiseQuestion({ sessionId, projectId: row.projectId, itemId, questions: asked.questions,
    harness: asked.reply ? { reply: asked.reply } : {} });
}
