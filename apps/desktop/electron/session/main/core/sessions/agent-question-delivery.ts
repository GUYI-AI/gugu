import { questionAnswerError, type PendingRequest, type Settlement } from '@gugu/session-core/session-record';
import { parseConversationLink } from '@gugu/core/shared/ui/guguLink';
import { log } from '@main/lib/logger';
import type { AskAnswer, AskResult } from '../asks/ask';
import { publicQuestionCard, type PublicQuestionCard } from './agent-question-model';

type Question = PendingRequest & { origin: NonNullable<PendingRequest['origin']> };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The archive owns the question and stable outbox id, rather than a process-local callback. */
export function questionDeliveryPayload(sourceLink: string | undefined, answerMessageId: string, publicCard?: PublicQuestionCard) {
  return { sourceLink: sourceLink ?? null, answerMessageId, deliveryVersion: 1, ...(publicCard ? { publicCard } : {}) };
}

function validStoredQuestionLink(sourceLink: unknown): boolean {
  return sourceLink == null || (typeof sourceLink === 'string' && Boolean(parseConversationLink(sourceLink)?.messageId));
}

function restoredAnswerId(settlement: Settlement, data: Record<string, unknown>): string {
  const legacyId = settlement.itemId.replace(/^agent-question:/, '');
  // Old pending cards had no outbox id. Their UUID can safely become one before the first answer.
  // Never replay an old resolved card: its former process used a different, unrecorded id.
  return data.deliveryVersion === 1 && typeof data.answerMessageId === 'string' ? data.answerMessageId
    : settlement.state === 'pending' && settlement.itemId.startsWith('agent-question:') ? legacyId : '';
}

function restoredQuestionAnswer(settlement: Settlement, questions: NonNullable<Settlement['questions']>): AskAnswer | null {
  if (settlement.optionId === 'discuss') return { optionId: 'discuss', by: settlement.resolvedBy ?? 'owner' };
  if (!settlement.optionId) return null;
  try {
    const answers: unknown = JSON.parse(settlement.optionId);
    if (!Array.isArray(answers) || questionAnswerError(questions, answers)) return null;
    return { optionId: 'answered', by: settlement.resolvedBy ?? 'owner', answers };
  } catch { return null; }
}

export function restoredAgentQuestion(settlement: Settlement): { request: Question; answerMessageId: string; answer?: AskAnswer } | null {
  if (settlement.origin?.source !== 'agent-question' || settlement.kind !== 'question' || !settlement.questions?.length
    || !settlement.title || !['pending', 'resolved'].includes(settlement.state)) return null;
  const payload = settlement.origin.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const data = payload as Record<string, unknown>;
  if (!validStoredQuestionLink(data.sourceLink)) return null;
  const answerMessageId = restoredAnswerId(settlement, data);
  if (!uuid.test(answerMessageId)) return null;
  const request: Question = { itemId: settlement.itemId, kind: 'question', title: settlement.title,
    skippable: true, canDiscuss: true,
    questions: settlement.questions, options: settlement.options ?? settlement.questions[0].options,
    ...(settlement.askedAt !== undefined ? { askedAt: settlement.askedAt } : {}),
    origin: { source: 'agent-question', payload: questionDeliveryPayload(typeof data.sourceLink === 'string' ? data.sourceLink : undefined, answerMessageId,publicQuestionCard(payload)) } };
  if (settlement.state === 'pending') return { request, answerMessageId };
  const answer = restoredQuestionAnswer(settlement, settlement.questions);
  return answer ? { request, answerMessageId, answer } : null;
}

export function deliverAgentQuestionAnswer(sessionId: string, projectId: string, request: Question, answerMessageId: string,
  result: Promise<AskResult>): void {
  void result.then(async (answer) => {
    if (typeof answer === 'string') return;
    const submitted = Boolean(answer.answers);
    const discussing = answer.optionId === 'discuss';
    const sourceLink = (request.origin.payload as { sourceLink?: string }).sourceLink;
    const source = sourceLink ? parseConversationLink(sourceLink) : null;
    const resultText = JSON.stringify({ question_id: request.itemId, state: discussing ? 'discuss' : submitted ? 'answered' : 'withdrawn',
      questions: request.questions?.map(q => q.question), ...(submitted ? { answers: answer.answers } : {}),
      ...(sourceLink ? { source_link: sourceLink } : {}),
      ...(source?.messageId ? { reply_destination: { chat_id: source.chatId, reply_to_message_id: source.messageId } } : {}),
    }).replaceAll('<', '\\u003c');
    const { sendMessage } = await import('./sendMessage');
    const sent = await sendMessage({ projectId, sessionId, clientMessageId: answerMessageId,
      text: `<gugu_question_answer>\n${resultText}\n</gugu_question_answer>\nThe owner explicitly ${discussing ? 'chose to discuss first; this question is no longer waiting for answers' : submitted ? 'submitted these answers' : 'withdrew this question'} in Gugu. Skipping a question or choosing to discuss first is not consent. Resume only the corresponding work; forward the answer to its executor. Any reply about this work belongs to reply_destination, never an unrelated later greeting.`, kind: 'session-direct' });
    if (sent.status === 'outcome-unknown') log.warn('agent question answer delivery outcome is unknown', { sessionId, itemId: request.itemId });
  }).catch((error: unknown) => log.error('agent question answer delivery failed', { sessionId, itemId: request.itemId, error: String(error) }));
}
