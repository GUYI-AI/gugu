// Relative `.ts` path: the phone runtime's node tests load this source directly, where `@gugu/core` does not resolve.
export { parseQuestionAnswers, questionAnswerError, questionAnswerText, readQuestionAnswerDelivery, questionReplyText, CODEX_QUESTION_REPLY_TAG } from '../../../core/src/shared/questionAnswer.ts'
export type { QuestionReply } from '../../../core/src/shared/questionAnswer.ts'
